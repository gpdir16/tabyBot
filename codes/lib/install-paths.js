import fs from "node:fs";

let dockerContainerCache = null;

export function isDockerContainer() {
    if (dockerContainerCache !== null) return dockerContainerCache;
    try {
        if (fs.existsSync("/.dockerenv")) {
            dockerContainerCache = true;
            return true;
        }
    } catch {
        // 파일 시스템 접근이 거부됨
    }
    const mode = process.env.TABYBOT_MODE?.trim().toLowerCase();
    const appRoot = process.env.APP_ROOT?.trim();
    dockerContainerCache = mode === "docker" && appRoot === "/app";
    return dockerContainerCache;
}
