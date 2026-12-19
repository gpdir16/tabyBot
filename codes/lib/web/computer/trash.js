import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import zlib from "node:zlib";
import crypto from "node:crypto";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { readJsonFile, writeJsonAtomic } from "../../atomic-file.js";
import { TRASH_DIR, opError, pathSize, removePath, uniqueName } from "./files-base.js";

const BLOCK = 512;
const ARCHIVE_EXT = ".qtn";
const EXTRACT_DIR = path.join(TRASH_DIR, "extract");
const MAX_ITEMS = 100;
const MAX_RESTORE = 100;

function pad512(size) {
    return (BLOCK - (size % BLOCK)) % BLOCK;
}

function octalField(value, length) {
    const text = Math.max(0, Math.floor(value)).toString(8);
    return `${text.padStart(length - 1, "0")}\0`;
}

function tarHeader({ name, mode, size, mtimeMs, type, linkname }) {
    const buf = Buffer.alloc(BLOCK, 0);
    Buffer.from(name, "utf8").subarray(0, 100).copy(buf, 0);
    buf.write(octalField(mode & 0o777, 8), 100, 8, "ascii");
    buf.write(octalField(0, 8), 108, 8, "ascii");
    buf.write(octalField(0, 8), 116, 8, "ascii");
    buf.write(octalField(size || 0, 12), 124, 12, "ascii");
    buf.write(octalField(Math.floor((mtimeMs || 0) / 1000), 12), 136, 12, "ascii");
    buf.write("        ", 148, 8, "ascii");
    buf.write(type, 156, 1, "ascii");
    if (linkname) Buffer.from(linkname, "utf8").subarray(0, 100).copy(buf, 157);
    buf.write("ustar", 257, 5, "ascii");
    buf.write("00", 263, 2, "ascii");
    let sum = 0;
    for (let i = 0; i < BLOCK; i += 1) sum += buf[i];
    buf.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148, 8, "ascii");
    return buf;
}

function gnuLongHeader(type, value) {
    const data = Buffer.from(`${value}\0`, "utf8");
    return Buffer.concat([
        tarHeader({ name: "././@LongLink", mode: 0, size: data.length, mtimeMs: 0, type }),
        data,
        Buffer.alloc(pad512(data.length)),
    ]);
}

function* walkEntries(full, name) {
    let st;
    try {
        st = fs.lstatSync(full);
    } catch {
        return;
    }
    if (st.isSymbolicLink()) {
        let link = "";
        try {
            link = fs.readlinkSync(full);
        } catch {
            link = "";
        }
        yield { name, type: "2", mode: 0o777, mtimeMs: st.mtimeMs, link };
        return;
    }
    if (st.isDirectory()) {
        yield { name: `${name}/`, type: "5", mode: st.mode & 0o777, mtimeMs: st.mtimeMs };
        let names = [];
        try {
            names = fs.readdirSync(full);
        } catch {
            return;
        }
        for (const child of names) yield* walkEntries(path.join(full, child), `${name}/${child}`);
        return;
    }
    if (st.isFile()) {
        yield { name, type: "0", mode: st.mode & 0o777, mtimeMs: st.mtimeMs, size: st.size, full };
    }
}

async function* tarChunks(entries) {
    for (const entry of entries) {
        if (Buffer.byteLength(entry.name, "utf8") > 100) yield gnuLongHeader("L", entry.name);
        if (entry.link && Buffer.byteLength(entry.link, "utf8") > 100) yield gnuLongHeader("K", entry.link);
        yield tarHeader({ ...entry, linkname: entry.link });
        if (entry.type !== "0") continue;
        const size = entry.size || 0;
        let left = size;
        const handle = await fsp.open(entry.full, "r").catch(() => null);
        if (!handle) {
            yield Buffer.alloc(size + pad512(size));
            continue;
        }
        try {
            const buf = Buffer.allocUnsafe(Math.min(size || 1, 256 * 1024));
            while (left > 0) {
                const { bytesRead } = await handle.read(buf, 0, Math.min(buf.length, left), null);
                if (!bytesRead) break;
                left -= bytesRead;
                yield Buffer.from(buf.subarray(0, bytesRead));
            }
        } finally {
            await handle.close();
        }
        if (left > 0) yield Buffer.alloc(left);
        const pad = pad512(size);
        if (pad) yield Buffer.alloc(pad);
    }
}

async function writeArchive(archivePath, fullPath) {
    fs.mkdirSync(path.dirname(archivePath), { recursive: true, mode: 0o700 });
    const stream = fs.createWriteStream(archivePath, { mode: 0o600, flags: "wx" });
    await pipeline(Readable.from(tarChunks(walkEntries(fullPath, path.basename(fullPath)))), zlib.createGzip({ level: 6 }), stream);
    fs.chmodSync(archivePath, 0o600);
}

function cString(buf) {
    const end = buf.indexOf(0);
    return buf.toString("utf8", 0, end === -1 ? buf.length : end);
}

function octalAt(header, start, length) {
    const text = header.toString("ascii", start, start + length).replace(/[\0 ]/g, "");
    const value = Number.parseInt(text, 8);
    return Number.isFinite(value) && value >= 0 ? value : 0;
}

function isZeroBlock(buf) {
    for (let i = 0; i < BLOCK; i += 1) if (buf[i] !== 0) return false;
    return true;
}

class ByteReader {
    constructor(stream) {
        this.iter = stream[Symbol.asyncIterator]();
        this.chunks = [];
        this.length = 0;
        this.done = false;
    }

    async fill(min) {
        while (this.length < min && !this.done) {
            const { value, done } = await this.iter.next();
            if (done) {
                this.done = true;
                break;
            }
            const chunk = Buffer.isBuffer(value) ? value : Buffer.from(value);
            if (!chunk.length) continue;
            this.chunks.push(chunk);
            this.length += chunk.length;
        }
        return this.length >= min;
    }

    async read(want) {
        if (want <= 0) return Buffer.alloc(0);
        await this.fill(want);
        const take = Math.min(want, this.length);
        if (!take) return Buffer.alloc(0);
        const out = Buffer.allocUnsafe(take);
        let offset = 0;
        while (offset < take) {
            const first = this.chunks[0];
            const need = take - offset;
            if (first.length <= need) {
                first.copy(out, offset);
                offset += first.length;
                this.chunks.shift();
            } else {
                first.copy(out, offset, 0, need);
                this.chunks[0] = first.subarray(need);
                offset += need;
            }
        }
        this.length -= take;
        return out;
    }

    async drain(want) {
        let left = want;
        while (left > 0) {
            const chunk = await this.read(Math.min(left, 256 * 1024));
            if (!chunk.length) return;
            left -= chunk.length;
        }
    }
}

function safeJoin(destDir, name) {
    const clean = String(name || "")
        .replace(/\\/g, "/")
        .replace(/^\/+/, "");
    const norm = path.posix.normalize(clean);
    if (!norm || norm === "." || norm === ".." || norm.startsWith("../")) return null;
    const root = path.resolve(destDir);
    const out = path.resolve(path.join(root, norm));
    if (out !== root && !out.startsWith(`${root}${path.sep}`)) return null;
    return out;
}

async function extractArchive(archivePath, destDir) {
    fs.mkdirSync(destDir, { recursive: true });
    const source = fs.createReadStream(archivePath);
    const gunzip = zlib.createGunzip();
    source.on("error", (err) => gunzip.destroy(err));
    const reader = new ByteReader(source.pipe(gunzip));
    let longName = "";
    let longLink = "";
    for (;;) {
        const header = await reader.read(BLOCK);
        if (header.length < BLOCK) return;
        if (isZeroBlock(header)) return;
        const type = String.fromCharCode(header[156] || 0x30);
        const size = octalAt(header, 124, 12);
        const mode = octalAt(header, 100, 8) & 0o777;
        const mtimeMs = octalAt(header, 136, 12) * 1000;

        if (type === "L" || type === "K") {
            const data = await reader.read(size);
            await reader.drain(pad512(size));
            if (type === "L") longName = cString(data);
            else longLink = cString(data);
            continue;
        }

        const prefix = cString(header.subarray(345, 500));
        const shortName = cString(header.subarray(0, 100));
        const name = longName || (prefix ? `${prefix}/${shortName}` : shortName);
        const linkname = longLink || cString(header.subarray(157, 257));
        longName = "";
        longLink = "";

        const out = safeJoin(destDir, name);
        if (!out) {
            await reader.drain(size + pad512(size));
            continue;
        }
        if (type === "5") {
            fs.mkdirSync(out, { recursive: true, mode: mode || 0o755 });
            await reader.drain(size + pad512(size));
            continue;
        }
        if (type === "2") {
            fs.mkdirSync(path.dirname(out), { recursive: true });
            try {
                fs.symlinkSync(linkname, out);
            } catch {
                // 이미 있는 링크는 건너뛴다
            }
            await reader.drain(size + pad512(size));
            continue;
        }
        if (type !== "0" && type !== "1") {
            await reader.drain(size + pad512(size));
            continue;
        }
        if (type === "1") {
            await reader.drain(size + pad512(size));
            continue;
        }

        fs.mkdirSync(path.dirname(out), { recursive: true, mode: 0o755 });
        const handle = await fsp.open(out, "w", mode || 0o644);
        let left = size;
        try {
            while (left > 0) {
                const chunk = await reader.read(Math.min(left, 256 * 1024));
                if (!chunk.length) break;
                await handle.write(chunk);
                left -= chunk.length;
            }
        } finally {
            await handle.close();
        }
        if (mode) {
            try {
                fs.chmodSync(out, mode);
            } catch {
                // 권한을 바꾸지 못해도 내용은 복원됐다
            }
        }
        if (left > 0) await reader.drain(left);
        await reader.drain(pad512(size));
        if (mtimeMs > 0) {
            try {
                fs.utimesSync(out, new Date(), new Date(mtimeMs));
            } catch {
                // 수정 시각은 보조 정보라 실패해도 넘어간다
            }
        }
    }
}

function ensureDirs(trashDir = TRASH_DIR) {
    fs.mkdirSync(path.join(trashDir, "store"), { recursive: true, mode: 0o700 });
}

function readIndex(trashDir = TRASH_DIR) {
    const data = readJsonFile(path.join(trashDir, "index.json"), null);
    const items = Array.isArray(data?.items) ? data.items.filter((it) => it && typeof it.id === "string" && typeof it.originalPath === "string") : [];
    return { items };
}

function writeIndex(index, trashDir = TRASH_DIR) {
    ensureDirs(trashDir);
    writeJsonAtomic(path.join(trashDir, "index.json"), { items: index.items }, { mode: 0o600 });
}

function archiveOf(entry, trashDir = TRASH_DIR) {
    const name = String(entry.archive || `${entry.id}${ARCHIVE_EXT}`);
    return path.join(trashDir, "store", path.basename(name));
}

export async function quarantineOne(fullPath, stat, { trashDir = TRASH_DIR } = {}) {
    ensureDirs(trashDir);
    const id = crypto.randomBytes(8).toString("hex");
    const archivePath = path.join(trashDir, "store", `${id}${ARCHIVE_EXT}`);
    const isDir = stat.isDirectory();
    const size = isDir ? pathSize(fullPath) : stat.size;
    let count = 1;
    if (isDir) {
        try {
            count = fs.readdirSync(fullPath).length;
        } catch {
            count = 0;
        }
    }
    try {
        await writeArchive(archivePath, fullPath);
        removePath(fullPath);
    } catch (err) {
        try {
            fs.unlinkSync(archivePath);
        } catch {
            // 아카이브가 아직 없으면 그만이다
        }
        throw err;
    }
    const entry = {
        id,
        name: path.basename(fullPath),
        originalPath: fullPath,
        kind: isDir ? "dir" : "file",
        size,
        count,
        deletedAt: new Date().toISOString(),
        archive: `${id}${ARCHIVE_EXT}`,
    };
    const index = readIndex(trashDir);
    index.items.push(entry);
    writeIndex(index, trashDir);
    return entry;
}

export function trashSummary() {
    const index = readIndex();
    const items = [...index.items].sort((a, b) => String(b.deletedAt).localeCompare(String(a.deletedAt)));
    const size = items.reduce((sum, it) => sum + (Number(it.size) || 0), 0);
    return { items, count: items.length, size };
}

export async function restoreItems(ids) {
    const index = readIndex();
    const restored = [];
    const errors = [];
    for (const id of String(ids || "")
        .split(",")
        .filter(Boolean)
        .slice(0, MAX_RESTORE)) {
        const entry = index.items.find((it) => it.id === id);
        if (!entry) {
            errors.push({ id, error: "not_found" });
            continue;
        }
        const archivePath = archiveOf(entry);
        if (!fs.existsSync(archivePath)) {
            errors.push({ id, error: "archive_missing" });
            continue;
        }
        const tmp = path.join(EXTRACT_DIR, entry.id);
        try {
            const parent = path.dirname(entry.originalPath);
            fs.mkdirSync(parent, { recursive: true });
            fs.mkdirSync(EXTRACT_DIR, { recursive: true, mode: 0o700 });
            removePath(tmp);
            await extractArchive(archivePath, tmp);
            const roots = fs.readdirSync(tmp);
            if (!roots.length) throw opError("restore_empty");
            const baseName = path.basename(entry.originalPath);
            if (roots.length === 1) {
                const from = path.join(tmp, roots[0]);
                let finalTarget = null;
                for (let attempt = 0; attempt < 3 && !finalTarget; attempt += 1) {
                    try {
                        const target = path.join(parent, uniqueName(parent, baseName));
                        moveNoClobber(from, target);
                        finalTarget = target;
                    } catch (err) {
                        if (err?.code !== "OP_TARGET_EXISTS") throw err;
                    }
                }
                if (!finalTarget) throw opError("target_exists");
                restored.push({ id, path: finalTarget });
            } else {
                const target = path.join(parent, uniqueName(parent, baseName));
                fs.mkdirSync(target, { recursive: true });
                for (const root of roots) moveNoClobber(path.join(tmp, root), path.join(target, root));
                restored.push({ id, path: target });
            }
            removePath(tmp);
            fs.unlinkSync(archivePath);
            index.items = index.items.filter((it) => it.id !== id);
            writeIndex(index);
        } catch (err) {
            removePath(tmp);
            errors.push({ id, error: err?.code || "restore_failed" });
        }
    }
    return { restored, errors, ...trashSummary() };
}

function moveNoClobber(src, dest) {
    if (fs.existsSync(dest)) throw opError("target_exists");
    fs.cpSync(src, dest, { recursive: true, force: false, errorOnExist: true, preserveTimestamps: true, verbatimSymlinks: true });
    removePath(src);
}

export function purgeItems(ids) {
    const index = readIndex();
    const purged = [];
    const errors = [];
    for (const id of String(ids || "")
        .split(",")
        .filter(Boolean)
        .slice(0, MAX_ITEMS)) {
        const entry = index.items.find((it) => it.id === id);
        if (!entry) {
            errors.push({ id, error: "not_found" });
            continue;
        }
        try {
            const archivePath = archiveOf(entry);
            if (fs.existsSync(archivePath)) fs.unlinkSync(archivePath);
            index.items = index.items.filter((it) => it.id !== id);
            writeIndex(index);
            purged.push({ id, name: entry.name });
        } catch (err) {
            errors.push({ id, error: err?.code || "purge_failed" });
        }
    }
    return { purged, errors, ...trashSummary() };
}

export function purgeAll() {
    const index = readIndex();
    return purgeItems(index.items.map((it) => it.id).join(","));
}
