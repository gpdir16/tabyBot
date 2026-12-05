import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { CODES_DIR, USER_DIR } from "./paths.js";
import { writeFileAtomic } from "./atomic-file.js";

const AVATARS_DIR = path.join(USER_DIR, "avatars");
const PRESETS_DIR = path.join(CODES_DIR, "public", "assets", "avatars");
const KEY_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export const MAX_AVATAR_BYTES = 2 * 1024 * 1024;

const FORMATS = [
    { ext: "png", mime: "image/png", test: (b) => b.length > 8 && b.subarray(0, 8).equals(PNG_MAGIC) },
    { ext: "jpg", mime: "image/jpeg", test: (b) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
    { ext: "gif", mime: "image/gif", test: (b) => b.length > 6 && /^GIF8[79]a$/.test(b.toString("latin1", 0, 6)) },
    {
        ext: "webp",
        mime: "image/webp",
        test: (b) => b.length > 12 && b.toString("latin1", 0, 4) === "RIFF" && b.toString("latin1", 8, 12) === "WEBP",
    },
];

function fileOf(key, format) {
    return path.join(AVATARS_DIR, `${key}.${format.ext}`);
}

export function isAvatarKey(key) {
    return KEY_RE.test(String(key || ""));
}

export function saveAvatar(key, buffer) {
    if (!isAvatarKey(key)) return { error: "not_found" };
    const format = FORMATS.find((f) => f.test(buffer));
    if (!format) return { error: "invalid_image" };
    writeFileAtomic(fileOf(key, format), buffer);
    for (const f of FORMATS) {
        if (f !== format) fs.rmSync(fileOf(key, f), { force: true });
    }
    return { version: crypto.createHash("sha256").update(buffer).digest("hex").slice(0, 12) };
}

export function removeAvatar(key) {
    if (!isAvatarKey(key)) return;
    for (const f of FORMATS) fs.rmSync(fileOf(key, f), { force: true });
}

export function avatarFile(key) {
    if (!isAvatarKey(key)) return null;
    for (const f of FORMATS) {
        const file = fileOf(key, f);
        try {
            const stat = fs.statSync(file);
            if (stat.isFile()) return { file, mime: f.mime, size: stat.size };
        } catch {
            // 이 형식으로는 저장되어 있지 않다
        }
    }
    return null;
}

const presetVersions = new Map();
function presetVersion(file) {
    const stat = fs.statSync(file);
    const hit = presetVersions.get(file);
    if (hit && hit.mtimeMs === stat.mtimeMs && hit.size === stat.size) return hit.version;
    const version = crypto.createHash("sha1").update(fs.readFileSync(file)).digest("hex").slice(0, 12);
    presetVersions.set(file, { mtimeMs: stat.mtimeMs, size: stat.size, version });
    return version;
}

export function listAvatarPresets() {
    let names;
    try {
        names = fs.readdirSync(PRESETS_DIR);
    } catch {
        // 폴더가 없으면 고를 것도 없다
        return [];
    }
    const exts = new Set([...FORMATS.map((f) => `.${f.ext}`), ".jpeg"]);
    return names
        .filter((name) => !name.startsWith(".") && exts.has(path.extname(name).toLowerCase()))
        .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
        .map((name) => ({
            name: path.basename(name, path.extname(name)),
            href: `/assets/avatars/${encodeURIComponent(name)}?v=${presetVersion(path.join(PRESETS_DIR, name))}`,
        }));
}
