import fs from "node:fs";
import path from "node:path";
import { USER_DIR, isSecretVaultPath } from "../../paths.js";
import {
    INLINE_OK,
    MAX_PATH_LENGTH,
    MAX_RESOLVE_PATHS,
    MAX_TEXT_BYTES,
    MIME,
    TRASH_DIR,
    kindOf,
    listDirectory,
    resolveIncoming,
    statOrNull,
} from "./files-base.js";
import { registerComputerFileWriteRoutes } from "./files-write.js";
import { trashSummary } from "./trash.js";

function sendFile(ctx, fullPath, stat) {
    const inline = ctx.query.inline === "1" && INLINE_OK.test(MIME[path.extname(fullPath).toLowerCase()] || "");
    const type = MIME[path.extname(fullPath).toLowerCase()] || "application/octet-stream";
    ctx.res.writeHead(200, {
        "Content-Type": type,
        "Content-Length": stat.size,
        "Content-Disposition": `${inline ? "inline" : "attachment"}; filename="${encodeURIComponent(path.basename(fullPath))}"`,
        "Cache-Control": "private, no-store",
    });
    if (ctx.req.method === "HEAD") {
        ctx.res.end();
        return;
    }
    fs.createReadStream(fullPath)
        .on("error", () => ctx.res.destroy())
        .pipe(ctx.res);
}

export function registerComputerFileRoutes(router) {
    router.add("GET", "/api/computer/files", (ctx) => {
        const full = resolveIncoming(ctx.query.path);
        if (!full) return ctx.json400("invalid_path");
        if (isSecretVaultPath(full)) return ctx.sendJson(403, { error: "protected_path" });
        const stat = statOrNull(full);
        if (!stat) return ctx.json404();
        if (stat.isFile()) {
            return ctx.json200({
                path: full,
                home: USER_DIR,
                parent: path.dirname(full),
                kind: "file",
                name: path.basename(full),
                size: stat.size,
                mtime: new Date(stat.mtimeMs).toISOString(),
                ext: path.extname(full).slice(1).toLowerCase(),
                entries: [],
            });
        }
        if (!stat.isDirectory()) return ctx.json400("not_a_directory");
        let listing;
        try {
            listing = listDirectory(full, { hidden: ctx.query.hidden === "1", sort: ctx.query.sort, order: ctx.query.order });
        } catch (err) {
            return ctx.json400(err?.code || "read_failed");
        }
        const entries = listing.entries.filter((entry) => !isSecretVaultPath(entry.path));
        ctx.json200({
            path: full,
            home: USER_DIR,
            parent: full === path.parse(full).root ? null : path.dirname(full),
            kind: "dir",
            entries,
            total: entries.length,
            truncated: listing.truncated,
        });
    });

    router.add("GET", "/api/computer/files/roots", (ctx) => {
        const systemRoot = path.parse(USER_DIR).root || "/";
        const places = [
            { id: "home", path: USER_DIR },
            { id: "root", path: systemRoot },
        ].map((place) => ({ ...place, exists: fs.existsSync(place.path) }));
        const trash = trashSummary();
        ctx.json200({
            home: USER_DIR,
            root: systemRoot,
            trashPath: TRASH_DIR,
            places,
            trash: { count: trash.count, size: trash.size },
        });
    });

    router.add("GET", "/api/computer/files/text", (ctx) => {
        const full = resolveIncoming(ctx.query.path);
        if (!full) return ctx.json400("invalid_path");
        if (isSecretVaultPath(full)) return ctx.sendJson(403, { error: "protected_path" });
        const stat = statOrNull(full);
        if (!stat?.isFile()) return ctx.json404();
        let fd;
        try {
            fd = fs.openSync(full, "r");
            const head = Buffer.alloc(Math.min(8000, stat.size));
            if (head.length) fs.readSync(fd, head, 0, head.length, 0);
            if (head.includes(0)) return ctx.json200({ path: full, size: stat.size, binary: true });
            const readBytes = Math.min(stat.size, MAX_TEXT_BYTES);
            const buf = Buffer.alloc(readBytes);
            if (readBytes) fs.readSync(fd, buf, 0, readBytes, 0);
            ctx.json200({
                path: full,
                name: path.basename(full),
                size: stat.size,
                truncated: stat.size > readBytes,
                text: buf.toString("utf8"),
            });
        } finally {
            if (fd !== undefined) fs.closeSync(fd);
        }
    });

    router.add("GET", "/api/computer/files/raw", (ctx) => {
        const full = resolveIncoming(ctx.query.path);
        if (!full) return ctx.json400("invalid_path");
        if (isSecretVaultPath(full)) return ctx.sendJson(403, { error: "protected_path" });
        const stat = statOrNull(full);
        if (!stat?.isFile()) return ctx.json404();
        sendFile(ctx, full, stat);
    });

    router.add("POST", "/api/computer/files/resolve", async (ctx) => {
        const body = await ctx.json().catch(() => ({}));
        const list = Array.isArray(body?.paths) ? body.paths.slice(0, MAX_RESOLVE_PATHS) : [];
        const results = list.map((raw) => {
            const input = String(raw ?? "").slice(0, MAX_PATH_LENGTH);
            const full = resolveIncoming(input);
            const stat = statOrNull(full);
            return {
                path: input,
                resolved: full || null,
                exists: Boolean(stat),
                kind: stat ? kindOf(stat) : null,
            };
        });
        ctx.json200({ results });
    });

    registerComputerFileWriteRoutes(router);
}
