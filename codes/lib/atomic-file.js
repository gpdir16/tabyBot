import fs from "node:fs";
import path from "node:path";

export function writeFileAtomic(filePath, data, { mode } = {}) {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const tmp = `${filePath}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, data, mode ? { encoding: "utf8", mode } : "utf8");
    fs.renameSync(tmp, filePath);
}

export function writeJsonAtomic(filePath, data, opts = {}) {
    writeFileAtomic(filePath, `${JSON.stringify(data, null, 2)}\n`, opts);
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
