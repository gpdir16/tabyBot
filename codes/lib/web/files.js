import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { pipeline } from "node:stream/promises";
import { Transform } from "node:stream";
import { UPLOADS_DIR } from "../paths.js";
import { writeJsonAtomic } from "../atomic-file.js";

const ROOT = UPLOADS_DIR;
const STORE_DIR = path.join(ROOT, "store");
const INDEX_PATH = path.join(ROOT, "index.json");

export const MAX_UPLOAD_BYTES = 1024 * 1024 * 1024; // 1GB

const EXT_MIME = {
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".gif": "image/gif",
    ".pdf": "application/pdf",
    ".txt": "text/plain; charset=utf-8",
    ".md": "text/markdown; charset=utf-8",
    ".csv": "text/csv; charset=utf-8",
    ".html": "text/html; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".zip": "application/zip",
};

export class UploadTooLargeError extends Error {
    constructor(maxBytes = MAX_UPLOAD_BYTES) {
        super("payload too large");
        this.code = "UPLOAD_TOO_LARGE";
        this.maxBytes = maxBytes;
    }
}

export class EmptyUploadError extends Error {
    constructor() {
        super("empty_upload");
        this.code = "EMPTY_UPLOAD";
    }
}

function readIndex() {
    try {
        const data = JSON.parse(fs.readFileSync(INDEX_PATH, "utf8"));
        return data && typeof data === "object" ? data : {};
    } catch {
        return {};
    }
}

function writeIndex(index) {
    fs.mkdirSync(ROOT, { recursive: true });
    writeJsonAtomic(INDEX_PATH, index);
}

function sanitizeFileName(originalName = "") {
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

function resolveStoredPath(id, name) {
    const named = path.join(STORE_DIR, id, name);
    if (fs.existsSync(named) && fs.statSync(named).isFile()) return named;
    return null;
}

function commitEntry(entry) {
    const index = readIndex();
    index[entry.id] = entry;
    writeIndex(index);
    return entry;
}

export async function saveUploadStream(req, mimeType, originalName = "", limitBytes = MAX_UPLOAD_BYTES) {
    const declared = Number(req.headers?.["content-length"]);
    if (Number.isFinite(declared) && declared > limitBytes) {
        throw new UploadTooLargeError(limitBytes);
    }

    const id = crypto.randomBytes(8).toString("hex");
    const safeName = sanitizeFileName(originalName);
    const dir = path.join(STORE_DIR, id);
    fs.mkdirSync(dir, { recursive: true });
    const destPath = path.join(dir, safeName);

    let size = 0;
    const counter = new Transform({
        transform(chunk, _enc, cb) {
            size += chunk.length;
            if (size > limitBytes) {
                cb(new UploadTooLargeError(limitBytes));
                return;
            }
            cb(null, chunk);
        },
    });

    try {
        await pipeline(req, counter, fs.createWriteStream(destPath));
    } catch (err) {
        try {
            fs.rmSync(dir, { recursive: true, force: true });
        } catch {
            // 부분 파일 정리 실패는 업로드 실패를 가리지 않는다
        }
        if (err?.code === "UPLOAD_TOO_LARGE" || err instanceof UploadTooLargeError) {
            throw err instanceof UploadTooLargeError ? err : new UploadTooLargeError(limitBytes);
        }
        throw err;
    }

    if (!size) {
        try {
            fs.rmSync(dir, { recursive: true, force: true });
        } catch {
            // ignore
        }
        throw new EmptyUploadError();
    }

    return commitEntry({
        id,
        name: safeName,
        mime: String(mimeType || "application/octet-stream"),
        size,
        kind: "upload",
        createdAt: new Date().toISOString(),
    });
}

export async function registerProducedFile(filePath, caption = "") {
    const stat = fs.statSync(filePath);
    if (stat.size > MAX_UPLOAD_BYTES) {
        throw new Error(
            `file too large to send (${(stat.size / 1073741824).toFixed(1)} GB > 1 GB). Retrying will fail again. Split it into parts under 1 GB (e.g. \`split -b 900m <file> <file>.part_\`) and send each part, or compress it first. The user cannot reach files inside this environment, so a path alone is no use to them.`,
        );
    }
    const id = crypto.randomBytes(8).toString("hex");
    const ext = path.extname(filePath).toLowerCase();
    const name = sanitizeFileName(path.basename(filePath));
    const dir = path.join(STORE_DIR, id);
    fs.mkdirSync(dir, { recursive: true });
    try {
        await pipeline(fs.createReadStream(filePath), fs.createWriteStream(path.join(dir, name)));
    } catch (err) {
        try {
            fs.rmSync(dir, { recursive: true, force: true });
        } catch {
            // 부분 복사 정리 실패는 원래 에러를 가리지 않는다
        }
        throw err;
    }
    return commitEntry({
        id,
        name,
        mime: EXT_MIME[ext] || "application/octet-stream",
        size: stat.size,
        kind: "file",
        caption: String(caption || "").slice(0, 1024),
        createdAt: new Date().toISOString(),
    });
}

export function getFile(id) {
    if (!/^[0-9a-f]{16}$/.test(String(id || ""))) return null;
    const entry = readIndex()[id];
    if (!entry) return null;
    const filePath = resolveStoredPath(id, entry.name);
    if (!filePath) return null;
    return { ...entry, filePath };
}

export function publicAttachment(file) {
    if (!file) return null;
    return {
        id: file.id,
        name: file.name,
        mime: file.mime,
        size: file.size,
        url: `/api/files/${file.id}`,
        ...(file.caption ? { caption: file.caption } : {}),
    };
}

export function storedAttachment(file) {
    return publicAttachment(file);
}
