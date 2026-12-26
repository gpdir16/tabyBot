import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

export function writeFileAtomic(filePath, data, { mode } = {}) {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    let fileMode = mode;
    if (fileMode === undefined) {
        try {
            const stat = fs.statSync(filePath);
            if (stat.isFile()) fileMode = stat.mode & 0o777;
        } catch {
            // 새 파일은 기본 권한을 쓴다
        }
    }
    const tmp = `${filePath}.tmp-${process.pid}-${crypto.randomBytes(6).toString("hex")}`;
    try {
        fs.writeFileSync(tmp, data, fileMode === undefined ? "utf8" : { encoding: "utf8", mode: fileMode });
        fs.renameSync(tmp, filePath);
    } catch (err) {
        try {
            fs.unlinkSync(tmp);
        } catch {
            // 임시 파일이 이미 없으면 정리할 것도 없다
        }
        throw err;
    }
}

export function writeJsonAtomic(filePath, data, opts = {}) {
    const json = JSON.stringify(data, null, opts.pretty === false ? 0 : 2);
    if (json === undefined) throw new TypeError("cannot write undefined JSON value");
    writeFileAtomic(filePath, `${json}\n`, opts);
}

export function readJsonFile(filePath, fallback = null, { label = "" } = {}) {
    if (!filePath) return fallback;
    try {
        return JSON.parse(fs.readFileSync(filePath, "utf8"));
    } catch (err) {
        if (label && err?.code !== "ENOENT") console.error(`tabyBot: invalid ${label}:`, err.message);
        return fallback;
    }
}
