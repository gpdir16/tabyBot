import fs from "node:fs";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { Transform } from "node:stream";
import { writeFileAtomic } from "../../atomic-file.js";
import {
    MAX_UPLOAD_BYTES,
    MAX_WRITE_BYTES,
    assertWritable,
    copyPath,
    movePath,
    normalizeName,
    opError,
    resolveIncoming,
    sanitizeUploadName,
    statOrNull,
    uniqueName,
} from "./files-base.js";
import { purgeAll, purgeItems, quarantineOne, restoreItems, trashSummary } from "./trash.js";

const MAX_PATHS = 200;

function fail(ctx, err) {
    const code = String(err?.code || "");
    if (code === "ENOENT") return ctx.json404();
    if (code === "EACCES" || code === "EPERM" || code === "EROFS") return ctx.json409("permission_denied");
    if (code === "EEXIST" || code === "ENOTEMPTY" || code === "OP_TARGET_EXISTS" || code === "OP_NAME_CONFLICT") {
        return ctx.json409("exists");
    }
    if (code === "ENOSPC" || code === "EDQUOT") return ctx.json409("no_space");
    if (code === "ENOTDIR") return ctx.json409("not_a_directory");
    if (code === "EISDIR") return ctx.json409("is_a_directory");
    if (code === "ENAMETOOLONG") return ctx.json400("name_too_long");
    if (code === "UPLOAD_TOO_LARGE" || code === "OP_UPLOAD_TOO_LARGE") {
        return ctx.json413("upload_too_large", { maxBytes: MAX_UPLOAD_BYTES });
    }
    if (code.startsWith("OP_")) return ctx.json400(code.slice(3).toLowerCase());
    return ctx.sendJson(500, { error: "file_op_failed", detail: String(err?.message || err) });
}

function bodyPaths(body) {
    return Array.isArray(body?.paths) ? body.paths.slice(0, MAX_PATHS) : [];
}

function trashState() {
    const summary = trashSummary();
    return { count: summary.count, size: summary.size, items: summary.items };
}

function looksBinary(fullPath) {
    let fd;
    try {
        fd = fs.openSync(fullPath, "r");
        const head = Buffer.alloc(8000);
        const read = fs.readSync(fd, head, 0, head.length, 0);
        return head.subarray(0, read).includes(0);
    } catch {
        return false;
    } finally {
        if (fd !== undefined) fs.closeSync(fd);
    }
}

export function registerComputerFileWriteRoutes(router) {
    router.add("POST", "/api/computer/files/mkdir", async (ctx) => {
        const body = await ctx.json().catch(() => ({}));
        const dir = resolveIncoming(body?.path);
        if (!dir || !statOrNull(dir)?.isDirectory()) return ctx.json404();
        try {
            const target = assertWritable(path.join(dir, normalizeName(body?.name)));
            fs.mkdirSync(target);
            ctx.json200({ path: target, name: path.basename(target) });
        } catch (err) {
            fail(ctx, err);
        }
    });

    router.add("POST", "/api/computer/files/rename", async (ctx) => {
        const body = await ctx.json().catch(() => ({}));
        const source = resolveIncoming(body?.path);
        const stat = statOrNull(source);
        if (!source || !stat) return ctx.json404();
        try {
            assertWritable(source);
            const name = normalizeName(body?.name);
            const target = assertWritable(path.join(path.dirname(source), name));
            if (target !== source) {
                if (fs.existsSync(target)) return ctx.json409("exists");
                fs.renameSync(source, target);
            }
            ctx.json200({
                path: target,
                name,
                size: stat.isFile() ? stat.size : null,
                mtime: new Date(stat.mtimeMs).toISOString(),
            });
        } catch (err) {
            fail(ctx, err);
        }
    });

    router.add("POST", "/api/computer/files/copy", async (ctx) => {
        const body = await ctx.json().catch(() => ({}));
        const mode = body?.mode === "cut" ? "cut" : "copy";
        const dest = resolveIncoming(body?.dest);
        if (!dest || !statOrNull(dest)?.isDirectory()) return ctx.json400("invalid_destination");
        const done = [];
        const errors = [];
        for (const raw of bodyPaths(body)) {
            const source = resolveIncoming(String(raw ?? ""));
            try {
                const stat = statOrNull(source);
                if (!source || !stat) throw opError("not_found");
                assertWritable(source, { allowProtected: mode === "copy" });
                assertWritable(dest);
                if (stat.isDirectory() && (dest === source || dest.startsWith(`${source}${path.sep}`))) {
                    throw opError("into_self");
                }
                const target = path.join(dest, uniqueName(dest, path.basename(source)));
                if (mode === "cut") movePath(source, target);
                else copyPath(source, target);
                done.push({ from: source, path: target, name: path.basename(target) });
            } catch (err) {
                errors.push({
                    path: String(raw ?? ""),
                    error: String(err?.code || "copy_failed")
                        .replace(/^OP_/, "")
                        .toLowerCase(),
                });
            }
        }
        if (!done.length && errors.length) {
            const first = errors[0].error;
            return ctx.sendJson(409, { error: first || "copy_failed", errors });
        }
        ctx.json200({ done, errors, mode, trash: trashState() });
    });

    router.add("POST", "/api/computer/files/write", async (ctx) => {
        const body = await ctx.json().catch(() => ({}));
        const full = resolveIncoming(body?.path);
        if (!full) return ctx.json400("invalid_path");
        const text = String(body?.text ?? "");
        if (Buffer.byteLength(text, "utf8") > MAX_WRITE_BYTES) {
            return ctx.json413("too_large", { maxBytes: MAX_WRITE_BYTES });
        }
        try {
            assertWritable(full);
            const stat = statOrNull(full);
            if (stat?.isDirectory()) throw opError("is_a_directory");
            if (stat?.isFile() && looksBinary(full)) return ctx.json409("binary_file");
            if (stat?.isFile() && body?.mtime) {
                const seen = Date.parse(String(body.mtime));
                if (Number.isFinite(seen) && Math.abs(stat.mtimeMs - seen) > 1500) {
                    return ctx.json409("conflict", { mtime: new Date(stat.mtimeMs).toISOString() });
                }
            }
            writeFileAtomic(full, text);
            const after = statOrNull(full);
            ctx.json200({
                path: full,
                size: after?.size ?? null,
                mtime: after ? new Date(after.mtimeMs).toISOString() : null,
            });
        } catch (err) {
            fail(ctx, err);
        }
    });

    router.add("POST", "/api/computer/files/upload", async (ctx) => {
        const dir = resolveIncoming(ctx.query.path);
        if (!dir || !statOrNull(dir)?.isDirectory()) return ctx.json404();
        let originalName = "";
        try {
            originalName = decodeURIComponent(String(ctx.req.headers["x-file-name"] || ""));
        } catch {
            originalName = String(ctx.req.headers["x-file-name"] || "");
        }
        const safeName = sanitizeUploadName(originalName);
        let target = path.join(dir, uniqueName(dir, safeName));
        const tmp = path.join(dir, `.upload-${process.pid}-${Date.now().toString(36)}-${Math.random().toString(16).slice(2)}`);
        let size = 0;
        const limiter = new Transform({
            transform(chunk, _enc, cb) {
                size += chunk.length;
                if (size > MAX_UPLOAD_BYTES) cb(opError("upload_too_large"));
                else cb(null, chunk);
            },
        });
        try {
            assertWritable(dir);
            assertWritable(target);
            await pipeline(ctx.req, limiter, fs.createWriteStream(tmp, { flags: "wx", mode: 0o644 }));
            if (!size) {
                fs.unlinkSync(tmp);
                return ctx.json400("empty_upload");
            }
            let linked = false;
            for (let attempt = 0; attempt < 100; attempt += 1) {
                if (attempt > 0) target = path.join(dir, uniqueName(dir, safeName));
                try {
                    fs.linkSync(tmp, target);
                    linked = true;
                    break;
                } catch (err) {
                    if (err?.code !== "EEXIST") throw err;
                }
            }
            if (!linked) throw opError("name_conflict");
            fs.unlinkSync(tmp);
            const name = path.basename(target);
            ctx.json200({
                name,
                path: target,
                size,
                mtime: new Date(fs.statSync(target).mtimeMs).toISOString(),
            });
        } catch (err) {
            try {
                fs.unlinkSync(tmp);
            } catch {
                // 이미 없는 임시 파일은 그냥 넘어간다
            }
            fail(ctx, err);
        }
    });

    router.add("POST", "/api/computer/files/trash", async (ctx) => {
        const body = await ctx.json().catch(() => ({}));
        const deleted = [];
        const errors = [];
        for (const raw of bodyPaths(body)) {
            const full = resolveIncoming(String(raw ?? ""));
            try {
                const stat = statOrNull(full);
                if (!full || !stat) throw opError("not_found");
                assertWritable(full);
                deleted.push(await quarantineOne(full, stat));
            } catch (err) {
                errors.push({
                    path: String(raw ?? ""),
                    error: String(err?.code || "trash_failed")
                        .replace(/^OP_/, "")
                        .toLowerCase(),
                });
            }
        }
        if (!deleted.length && errors.length) {
            return ctx.sendJson(409, { error: errors[0].error || "trash_failed", errors });
        }
        ctx.json200({ deleted, errors, trash: trashState() });
    });

    router.add("GET", "/api/computer/files/trash", (ctx) => {
        ctx.json200(trashState());
    });

    router.add("POST", "/api/computer/files/trash/restore", async (ctx) => {
        const body = await ctx.json().catch(() => ({}));
        const ids = Array.isArray(body?.ids) ? body.ids : [];
        try {
            if (!ids.length) return ctx.json400("empty_selection");
            ctx.json200(await restoreItems(ids.join(",")));
        } catch (err) {
            fail(ctx, err);
        }
    });

    router.add("POST", "/api/computer/files/trash/purge", async (ctx) => {
        const body = await ctx.json().catch(() => ({}));
        try {
            if (body?.all) return ctx.json200(purgeAll());
            const ids = Array.isArray(body?.ids) ? body.ids : [];
            if (!ids.length) return ctx.json400("empty_selection");
            ctx.json200(purgeItems(ids.join(",")));
        } catch (err) {
            fail(ctx, err);
        }
    });
}
