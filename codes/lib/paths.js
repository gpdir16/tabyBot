import "./load-install-env.js";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isManagedInstallEntry } from "./install-paths.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DERIVED_CODES_DIR = path.resolve(__dirname, "..");
const DERIVED_APP_ROOT = path.resolve(DERIVED_CODES_DIR, "..");

const MANAGED_INSTALL = isManagedInstallEntry();
function resolvePathEnv(envKey, derived) {
    const raw = process.env[envKey]?.trim();
    if (!raw) return derived;
    const resolved = path.resolve(raw);
    if (MANAGED_INSTALL) return resolved;
    return resolved === derived ? resolved : derived;
}

export const CODES_DIR = resolvePathEnv("CODES_DIR", DERIVED_CODES_DIR);
export const APP_ROOT = resolvePathEnv("APP_ROOT", DERIVED_APP_ROOT);
export const USER_DIR = resolvePathEnv("USER_DIR", path.join(DERIVED_APP_ROOT, "user"));
export const SESSION_DIR = path.join(USER_DIR, "session");
export const CONFIG_DIR = resolvePathEnv("CONFIG_DIR", path.join(DERIVED_CODES_DIR, "config"));
export const SKILLS_SYSTEM_DIR = path.join(CODES_DIR, "skills");
export const TEMPLATES_USER_DIR = path.join(CODES_DIR, "templates", "user");
const HOME_DIR = process.env.HOME || "/root";
export const AGENTS_SKILLS_LINK = path.join(HOME_DIR, ".agents", "skills");

export function resolveAgentPath(rawPath) {
    const trimmed = rawPath?.trim();
    if (!trimmed) return null;
    let base;
    if (path.isAbsolute(trimmed)) {
        base = trimmed;
    } else {
        base = path.join(USER_DIR, trimmed);
    }
    return path.normalize(path.resolve(base));
}

// macOS와 iOS는 한글 파일명을 NFD로 주고 모델은 NFC로 보내는 일이 많다. 눈으로는 같아 보여서 찾지 못하면
// 다른 정규화 형태로도 찾는다.
export function resolveExistingAgentPath(rawPath) {
    const resolved = resolveAgentPath(rawPath);
    if (!resolved || fs.existsSync(resolved)) return resolved;
    for (const form of ["NFC", "NFD"]) {
        const alt = resolved.normalize(form);
        if (alt !== resolved && fs.existsSync(alt)) return alt;
    }
    return resolved;
}
