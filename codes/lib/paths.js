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
export const CONFIG_DIR = resolvePathEnv("CONFIG_DIR", path.join(DERIVED_CODES_DIR, "config"));
export const SKILLS_SYSTEM_DIR = path.join(CODES_DIR, "skills");
export const TEMPLATES_USER_DIR = path.join(CODES_DIR, "templates", "user");

export function buildUserLayout(userDir = USER_DIR) {
    const root = userDir;
    const system = (...parts) => path.join(root, "system", ...parts);
    return {
        userDir: root,
        agentsDir: path.join(root, "agents"),
        sharedMemory: path.join(root, "agents", "memory.md"),
        skillsDir: path.join(root, "skills"),
        systemDir: system(),
        configDir: system("config"),
        settings: system("config", "settings.json"),
        agentsJson: system("config", "agents.json"),
        groupsJson: system("config", "groups.json"),
        mcpJson: system("config", "mcp.json"),
        secretsDir: system("secrets"),
        secretsJson: system("secrets", "secrets.json"),
        secretKey: system("secrets", "secret-key"),
        webAuth: system("secrets", "web-auth.json"),
        webPush: system("secrets", "web-push.json"),
        codexAuth: system("secrets", "codex-auth.json"),
        grokAuth: system("secrets", "grok-auth.json"),
        githubCopilotAuth: system("secrets", "github-copilot-auth.json"),
        stateDir: system("state"),
        notices: system("state", "notices.json"),
        cacheKeepalive: system("state", "cache-keepalive.json"),
        proactiveState: system("state", "proactive-state.json"),
        usageLog: system("state", "usage-log.json"),
        todosJson: system("data", "todos.json"),
        sessionDir: system("session"),
        uploadsDir: system("uploads"),
        dreamsDir: system("dreams"),
        backupsDir: system("backups"),
        camofoxDir: system("camofox"),
        avatarsDir: system("avatars"),
        tempDir: system("temp"),
        modelMeta: system("temp", "model-meta.json"),
        openrouterAliases: system("temp", "openrouter-aliases.json"),
        updateState: system("temp", "update-state.json"),
        trashDir: system("trash"),
    };
}

const USER_LAYOUT = buildUserLayout(USER_DIR);

export const AGENTS_DIR = USER_LAYOUT.agentsDir;
export const SHARED_MEMORY_PATH = USER_LAYOUT.sharedMemory;
export const SKILLS_DIR = USER_LAYOUT.skillsDir;

export const SYSTEM_SECRETS_DIR = USER_LAYOUT.secretsDir;

export function isSecretVaultPath(targetPath) {
    if (!targetPath) return false;
    let current = path.resolve(String(targetPath));
    const suffix = [];
    while (!fs.existsSync(current)) {
        const parent = path.dirname(current);
        if (parent === current) break;
        suffix.unshift(path.basename(current));
        current = parent;
    }
    let real;
    try {
        real = fs.realpathSync(current);
    } catch {
        real = current;
    }
    const resolved = path.join(real, ...suffix);
    let root = path.resolve(SYSTEM_SECRETS_DIR);
    try {
        root = fs.realpathSync(root);
    } catch {
        // 없는 디렉터리는 경로 비교만 한다
    }
    return resolved === root || resolved.startsWith(`${root}${path.sep}`);
}
export const SESSION_DIR = USER_LAYOUT.sessionDir;
export const UPLOADS_DIR = USER_LAYOUT.uploadsDir;
export const DREAMS_DIR = USER_LAYOUT.dreamsDir;
export const CAMOFOX_DIR = USER_LAYOUT.camofoxDir;
export const AVATARS_DIR = USER_LAYOUT.avatarsDir;
export const TEMP_DIR = USER_LAYOUT.tempDir;
export const TRASH_DIR = USER_LAYOUT.trashDir;

export const SETTINGS_PATH = USER_LAYOUT.settings;
export const AGENTS_PATH = USER_LAYOUT.agentsJson;
export const GROUPS_PATH = USER_LAYOUT.groupsJson;
export const MCP_CONFIG_PATH = USER_LAYOUT.mcpJson;

export const SECRETS_PATH = USER_LAYOUT.secretsJson;
export const SECRET_KEY_PATH = USER_LAYOUT.secretKey;
export const WEB_AUTH_PATH = USER_LAYOUT.webAuth;
export const WEB_PUSH_PATH = USER_LAYOUT.webPush;
export const CODEX_AUTH_PATH = USER_LAYOUT.codexAuth;
export const GROK_AUTH_PATH = USER_LAYOUT.grokAuth;
export const GITHUB_COPILOT_AUTH_PATH = USER_LAYOUT.githubCopilotAuth;

export const NOTICES_PATH = USER_LAYOUT.notices;
export const CACHE_KEEPALIVE_PATH = USER_LAYOUT.cacheKeepalive;
export const PROACTIVE_STATE_PATH = USER_LAYOUT.proactiveState;
export const USAGE_LOG_PATH = USER_LAYOUT.usageLog;
export const TODOS_PATH = USER_LAYOUT.todosJson;

export const MODEL_META_PATH = USER_LAYOUT.modelMeta;
export const OPENROUTER_ALIASES_PATH = USER_LAYOUT.openrouterAliases;
export const UPDATE_STATE_PATH = USER_LAYOUT.updateState;

export function agentDir(agentId) {
    const id = String(agentId || "main");
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(id)) return path.join(AGENTS_DIR, "main");
    return path.join(AGENTS_DIR, id);
}

export function agentMemoryPath(agentId) {
    return path.join(agentDir(agentId), "memory.md");
}

export function agentWorkDir(agentId) {
    return path.join(agentDir(agentId), "work");
}

export function agentWorkPath(agentId, ...parts) {
    return path.join(agentWorkDir(agentId), ...parts);
}

export function resolveAgentPath(rawPath, agentId = "main") {
    const trimmed = String(rawPath ?? "").trim();
    if (!trimmed) return null;
    const base = path.isAbsolute(trimmed) ? trimmed : path.join(agentWorkDir(agentId), trimmed);
    return path.normalize(path.resolve(base));
}

// macOS와 iOS는 한글 파일명을 NFD로 주고 모델은 NFC로 보내는 일이 많다. 눈으로는 같아 보여서 찾지 못하면
// 다른 정규화 형태로도 찾는다.
export function resolveExistingAgentPath(rawPath, agentId = "main") {
    const resolved = resolveAgentPath(rawPath, agentId);
    if (!resolved || fs.existsSync(resolved)) return resolved;
    for (const form of ["NFC", "NFD"]) {
        const alt = resolved.normalize(form);
        if (alt !== resolved && fs.existsSync(alt)) return alt;
    }
    return resolved;
}
