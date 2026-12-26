import fs from "node:fs";
import path from "node:path";
import { APP_ROOT, CODES_DIR, USER_DIR, TRASH_DIR as SYSTEM_TRASH_DIR, isSecretVaultPath, resolveAgentPath } from "../../paths.js";

export const MAX_TEXT_BYTES = 1024 * 1024;
export const MAX_WRITE_BYTES = 2 * 1024 * 1024;
export const MAX_UPLOAD_BYTES = 1024 * 1024 * 1024;
const MAX_NAME_LENGTH = 200;
export const MAX_PATH_LENGTH = 4096;
export const MAX_RESOLVE_PATHS = 100;
const MAX_ROWS = 5000;

export const TRASH_DIR = SYSTEM_TRASH_DIR;

export const MIME = {
    ".txt": "text/plain; charset=utf-8",
    ".md": "text/markdown; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".cjs": "text/javascript; charset=utf-8",
    ".ts": "text/typescript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".html": "text/html; charset=utf-8",
    ".csv": "text/csv; charset=utf-8",
    ".log": "text/plain; charset=utf-8",
    ".yaml": "text/yaml; charset=utf-8",
    ".yml": "text/yaml; charset=utf-8",
    ".xml": "application/xml; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".gif": "image/gif",
    ".webp": "image/webp",
    ".avif": "image/avif",
    ".pdf": "application/pdf",
    ".mp4": "video/mp4",
    ".webm": "video/webm",
    ".mov": "video/quicktime",
    ".mp3": "audio/mpeg",
    ".wav": "audio/wav",
    ".ogg": "audio/ogg",
    ".m4a": "audio/mp4",
    ".zip": "application/zip",
    ".gz": "application/gzip",
    ".tar": "application/x-tar",
};

// svg와 html은 스크립트를 실행할 수 있어 항상 첨부로 내려보낸다.
export const INLINE_OK = /^(image\/(?:png|jpeg|gif|webp|avif)|application\/pdf|video\/|audio\/)/i;

const NAME_COLLATOR = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

export function resolveIncoming(rawPath) {
    const raw = String(rawPath ?? "").trim();
    if (!raw) return USER_DIR;
    if (raw.length > MAX_PATH_LENGTH) return null;
    if (raw === "~") return process.env.HOME || "/root";
    if (raw.startsWith("~/")) return path.join(process.env.HOME || "/root", raw.slice(2));
    return resolveAgentPath(raw);
}

export function statOrNull(fullPath) {
    if (!fullPath) return null;
    try {
        return fs.statSync(fullPath);
    } catch {
        return null;
    }
}

export function kindOf(stat) {
    return stat.isDirectory() ? "dir" : stat.isFile() ? "file" : "other";
}

function entryOf(dir, name) {
    const full = path.join(dir, name);
    const stat = statOrNull(full);
    if (!stat) return null;
    return {
        name,
        path: full,
        kind: kindOf(stat),
        size: stat.isFile() ? stat.size : null,
        mtime: new Date(stat.mtimeMs).toISOString(),
        ext: stat.isFile() ? path.extname(name).slice(1).toLowerCase() : "",
    };
}

export function listDirectory(dir, opt = {}) {
    const hidden = Boolean(opt.hidden);
    const sort = opt.sort === "size" || opt.sort === "mtime" ? opt.sort : "name";
    const desc = opt.order === "desc";
    const names = fs.readdirSync(dir);
    const all = [];
    for (const name of names) {
        if (!hidden && name.startsWith(".")) continue;
        const entry = entryOf(dir, name);
        if (entry) all.push(entry);
    }
    all.sort((a, b) => {
        if (a.kind !== b.kind) {
            if (a.kind === "dir") return -1;
            if (b.kind === "dir") return 1;
        }
        let result;
        if (sort === "size") result = (a.size || 0) - (b.size || 0);
        else if (sort === "mtime") result = Date.parse(a.mtime) - Date.parse(b.mtime);
        else result = NAME_COLLATOR.compare(a.name, b.name);
        if (result === 0) result = NAME_COLLATOR.compare(a.name, b.name);
        return desc ? -result : result;
    });
    return { entries: all.slice(0, MAX_ROWS), total: all.length, truncated: all.length > MAX_ROWS };
}

function realResolvedPath(resolved) {
    let current = path.resolve(resolved);
    const suffix = [];
    while (!fs.existsSync(current)) {
        const parent = path.dirname(current);
        if (parent === current) break;
        suffix.unshift(path.basename(current));
        current = parent;
    }
    try {
        const real = fs.realpathSync(current);
        return path.join(real, ...suffix);
    } catch {
        return path.join(current, ...suffix);
    }
}

function isSecretTarget(resolved) {
    return isSecretVaultPath(resolved);
}

function isProtectedTarget(resolved) {
    if (!resolved) return true;
    const target = realResolvedPath(resolved);
    const prefix = target.endsWith(path.sep) ? target : `${target}${path.sep}`;
    const codesRoot = path.resolve(CODES_DIR);
    if (target === codesRoot || target.startsWith(`${codesRoot}${path.sep}`)) return true;
    for (const root of [path.resolve(APP_ROOT), codesRoot, path.resolve(USER_DIR)]) {
        if (target === root || root.startsWith(prefix)) return true;
    }
    return false;
}

function isTrashStorePath(resolved) {
    if (!resolved) return false;
    const target = path.resolve(resolved);
    const store = path.resolve(TRASH_DIR);
    return target === store || target.startsWith(`${store}${path.sep}`);
}

export function assertWritable(resolved, { allowProtected = false } = {}) {
    if (!resolved) throw opError("invalid_path");
    const target = realResolvedPath(resolved);
    if (isTrashStorePath(target)) throw opError("trash_path");
    if (isSecretTarget(target)) throw opError("protected_path");
    if (target === path.parse(target).root) throw opError("protected_path");
    if (!allowProtected && isProtectedTarget(target)) throw opError("protected_path");
    return resolved;
}

export function opError(code, detail = "") {
    return Object.assign(new Error(detail || code), { code: `OP_${code.toUpperCase()}` });
}

export function normalizeName(raw) {
    const name = String(raw ?? "")
        .normalize("NFC")
        .trim();
    if (!name) throw opError("empty_name");
    if (name === "." || name === "..") throw opError("bad_name");
    if (/[/\\]/.test(name) || /\p{Cc}/u.test(name)) throw opError("bad_name");
    if (name.length > MAX_NAME_LENGTH || Buffer.byteLength(name, "utf8") > 255) throw opError("name_too_long");
    return name;
}

export function sanitizeUploadName(originalName) {
    const base = path.basename(
        String(originalName || "")
            .normalize("NFC")
            .replace(/\\/g, "/"),
    );
    const cleaned = base
        .replace(/[^\p{L}\p{N}._\- ()[\]]+/gu, "_")
        .replace(/^\.+$/, "")
        .slice(0, 120)
        .trim();
    return cleaned || "upload";
}

export function uniqueName(dir, name) {
    if (!fs.existsSync(path.join(dir, name))) return name;
    const ext = path.extname(name);
    const base = ext ? name.slice(0, -ext.length) : name;
    for (let i = 2; i < 1000; i += 1) {
        const candidate = `${base} ${i}${ext}`;
        if (!fs.existsSync(path.join(dir, candidate))) return candidate;
    }
    throw opError("name_conflict");
}

export function pathSize(fullPath, cap = 50_000) {
    let total = 0;
    let seen = 0;
    const walk = (p) => {
        if (seen >= cap) return;
        let st;
        try {
            st = fs.lstatSync(p);
        } catch {
            return;
        }
        if (st.isSymbolicLink()) return;
        seen += 1;
        if (st.isFile()) {
            total += st.size;
            return;
        }
        if (!st.isDirectory()) return;
        let names;
        try {
            names = fs.readdirSync(p);
        } catch {
            return;
        }
        for (const name of names) walk(path.join(p, name));
    };
    walk(fullPath);
    return total;
}

export function movePath(src, dest) {
    try {
        fs.renameSync(src, dest);
        return;
    } catch (err) {
        if (err?.code !== "EXDEV") throw err;
    }
    copyPath(src, dest);
    removePath(src);
}

export function copyPath(src, dest) {
    fs.cpSync(src, dest, {
        recursive: true,
        force: false,
        errorOnExist: true,
        preserveTimestamps: true,
        dereference: false,
        verbatimSymlinks: true,
    });
}

export function removePath(target) {
    fs.rmSync(target, { recursive: true, force: true, maxRetries: 2 });
}
