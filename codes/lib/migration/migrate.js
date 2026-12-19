import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { writeJsonAtomic, writeFileAtomic } from "../atomic-file.js";
import { CODES_DIR } from "../paths.js";
import { layoutOf } from "./layout.js";
import { legacyAgentTodosPlan } from "./legacy-todos.js";

export class MigrationError extends Error {
    constructor(code, detail = "") {
        super(detail || code);
        this.code = code;
    }
}

function exists(filePath) {
    try {
        fs.lstatSync(filePath);
        return true;
    } catch {
        return false;
    }
}

function isDir(filePath) {
    try {
        return fs.lstatSync(filePath).isDirectory();
    } catch {
        return false;
    }
}

function readWebPushSource(dir) {
    let vapid = null;
    try {
        const raw = JSON.parse(fs.readFileSync(path.join(dir, "vapid.json"), "utf8"));
        if (raw?.publicKey && raw?.privateKey) vapid = { publicKey: raw.publicKey, privateKey: raw.privateKey };
    } catch {
        vapid = null;
    }
    const subscriptions = [];
    const subsDir = path.join(dir, "subs");
    let names = [];
    try {
        names = fs.readdirSync(subsDir).filter((name) => name.endsWith(".json"));
    } catch {
        names = [];
    }
    for (const name of names) {
        const file = path.join(subsDir, name);
        try {
            const raw = JSON.parse(fs.readFileSync(file, "utf8"));
            if (typeof raw?.endpoint !== "string" || !raw.keys?.p256dh || !raw.keys?.auth) continue;
            const stat = fs.statSync(file);
            const deviceId = typeof raw.deviceId === "string" ? raw.deviceId.slice(0, 64) : "";
            subscriptions.push({
                endpoint: raw.endpoint,
                keys: { p256dh: raw.keys.p256dh, auth: raw.keys.auth },
                updatedAt: new Date(stat.mtimeMs).toISOString(),
                ...(deviceId ? { deviceId } : {}),
            });
        } catch {
            // 깨진 구독 파일은 건너뛴다
        }
    }
    return { version: 1, vapid, subscriptions };
}

const LEGACY_MODEL_FIELDS = ["model", "openRouterPins", "openRouterProvider", "autoMode", "autoModelCandidates"];

function providerConnection(provider) {
    const out = provider && typeof provider === "object" && !Array.isArray(provider) ? { ...provider } : {};
    for (const field of LEGACY_MODEL_FIELDS) delete out[field];
    if (!out.id || out.id === "custom") out.id = "default";
    return out;
}

function defaultProviderBaseURL() {
    try {
        const raw = JSON.parse(fs.readFileSync(path.join(CODES_DIR, "config", "provider", "default.json"), "utf8"));
        return String(raw?.baseURL || "")
            .trim()
            .replace(/\/+$/, "");
    } catch {
        return "https://api.openai.com/v1";
    }
}

function isLegacyCustomProvider(provider) {
    const id = String(provider?.id || "default");
    if (id === "custom") return true;
    if (id !== "default") return false;
    const baseURL = String(provider?.baseURL || "")
        .trim()
        .replace(/\/+$/, "");
    return Boolean(baseURL) && baseURL !== defaultProviderBaseURL();
}

function legacyModelPreset(settings, provider, profileUid) {
    const legacyModel = String(provider?.model || "").trim();
    const providerId = provider?.id || "default";
    let model = legacyModel;
    if (providerId === "github-copilot" && provider?.autoMode !== false) model = "auto";
    const preset = {
        uid: "initial",
        name: "",
        profile: profileUid,
        model,
        thinkingLevel: String(settings.thinkingLevel || ""),
    };
    const pins = provider?.openRouterPins;
    const pin = pins && typeof pins === "object" && pins[legacyModel] ? String(pins[legacyModel]) : String(provider?.openRouterProvider || "");
    if (pin) preset.openRouterPin = pin;
    if (Array.isArray(provider?.autoModelCandidates)) preset.autoModelCandidates = provider.autoModelCandidates.map(String);
    return preset;
}

function planSettingsTransform(userDir) {
    const src = path.join(userDir, "config.json");
    if (!exists(src)) return null;
    let data;
    try {
        data = JSON.parse(fs.readFileSync(src, "utf8"));
    } catch {
        throw new MigrationError("invalid_settings", `Invalid config.json: ${src}`);
    }
    if (!data || typeof data !== "object" || Array.isArray(data)) {
        throw new MigrationError("invalid_settings", `Invalid config.json: ${src}`);
    }
    const legacyProvider = data.provider && typeof data.provider === "object" && !Array.isArray(data.provider) ? data.provider : null;
    let profiles = Array.isArray(data.providerProfiles)
        ? data.providerProfiles.filter((item) => item && typeof item === "object" && typeof item.uid === "string" && item.uid)
        : [];
    let activeUid = typeof data.activeProviderProfile === "string" ? data.activeProviderProfile : "";
    let active = profiles.find((profile) => profile.uid === activeUid) || null;
    const modelProvider = legacyProvider || active?.provider || profiles[0]?.provider || null;
    profiles = profiles.map((profile) => ({ ...profile, provider: providerConnection(profile.provider) }));
    active = profiles.find((profile) => profile.uid === activeUid) || null;
    if (legacyProvider && active) {
        active.provider = { ...active.provider, ...providerConnection(legacyProvider) };
        if (isLegacyCustomProvider(legacyProvider)) active.custom = true;
    }
    if (!profiles.length) {
        const provider = legacyProvider || { id: "default" };
        const profile = { uid: "initial", name: "", provider: providerConnection(provider) };
        if (isLegacyCustomProvider(provider)) profile.custom = true;
        profiles = [profile];
        active = profile;
        activeUid = profile.uid;
    } else if (!active) {
        active = profiles[0];
        activeUid = active.uid;
    }
    if (!Array.isArray(data.modelPresets) || !data.modelPresets.some((preset) => preset && typeof preset === "object" && preset.uid)) {
        data.modelPresets = [legacyModelPreset(data, modelProvider, activeUid)];
        data.defaultModelPreset = data.modelPresets[0].uid;
    }
    data.providerProfiles = profiles;
    data.activeProviderProfile = activeUid;
    delete data.provider;
    return data;
}

function addMove(ops, conflicts, id, from, to, extra = {}) {
    if (!exists(from)) return;
    if (exists(to)) {
        conflicts.push(`destination exists: ${to} (from ${from})`);
        return;
    }
    ops.push({ type: "move", id, from, to, ...extra });
}

function planStateFilesMigration(userDir, L, ops, conflicts) {
    for (const name of ["cache-keepalive.json", "proactive-state.json", "usage-log.json"]) {
        const sources = [path.join(userDir, name), path.join(L.systemDir, name)].filter(exists);
        if (sources.length > 1) {
            conflicts.push(`multiple sources for ${name}: ${sources.join(", ")}`);
            continue;
        }
        if (sources.length === 1) addMove(ops, conflicts, name, sources[0], path.join(L.stateDir, name));
    }
}

function planWebPushMigration(userDir, L, backupRoot, ops, conflicts) {
    const pushSources = [path.join(userDir, "web-push"), path.join(L.systemDir, "web-push")].filter(exists);
    if (pushSources.length > 1) {
        conflicts.push(`multiple web-push sources: ${pushSources.join(", ")}`);
        return;
    }
    if (!pushSources.length) return;
    if (exists(L.webPush)) {
        conflicts.push(`destination exists: ${L.webPush} (from ${pushSources[0]})`);
        return;
    }
    ops.push({
        type: "webpush",
        id: "web-push",
        from: pushSources[0],
        to: L.webPush,
        backup: path.join(backupRoot, "web-push"),
        data: readWebPushSource(pushSources[0]),
    });
}

function planLegacyTempMigration(userDir, L, ops, conflicts) {
    const oldTemp = path.join(userDir, "temp");
    if (!exists(oldTemp)) return;
    if (!isDir(oldTemp)) {
        conflicts.push(`legacy temp is not a directory: ${oldTemp}`);
        return;
    }
    for (const name of fs.readdirSync(oldTemp).sort()) {
        const src = path.join(oldTemp, name);
        if (name === "web-files") {
            addMove(ops, conflicts, `temp/${name}`, src, L.uploadsDir);
        } else if (name === "trash") {
            if (!isDir(src)) {
                conflicts.push(`legacy temp trash is not a directory: ${src}`);
                continue;
            }
            for (const child of fs.readdirSync(src).sort()) {
                addMove(ops, conflicts, `temp/trash/${child}`, path.join(src, child), path.join(L.trashDir, child));
            }
            ops.push({ type: "rmdir", id: "temp/trash", path: src });
        } else {
            addMove(ops, conflicts, `temp/${name}`, src, path.join(L.tempDir, name));
        }
    }
    ops.push({ type: "rmdir", id: "temp", path: oldTemp });
}

function planDreamsMigration(userDir, L, ops, conflicts) {
    const oldDreams = path.join(userDir, "dreams");
    const backupsSources = [path.join(oldDreams, "backups"), path.join(L.dreamsDir, "backups")].filter(exists);
    if (backupsSources.length > 1) {
        conflicts.push(`multiple sources for dreams/backups: ${backupsSources.join(", ")}`);
    } else if (backupsSources.length === 1) {
        addMove(ops, conflicts, "dreams/backups", backupsSources[0], L.backupsDir);
    }
    if (!exists(oldDreams)) return;
    if (!isDir(oldDreams)) {
        addMove(ops, conflicts, "dreams", oldDreams, L.dreamsDir);
        return;
    }
    for (const name of fs.readdirSync(oldDreams).sort()) {
        if (name === "backups") continue;
        addMove(ops, conflicts, `dreams/${name}`, path.join(oldDreams, name), path.join(L.dreamsDir, name));
    }
    ops.push({ type: "rmdir", id: "dreams", path: oldDreams });
}

export function planSystemMigration(userDir, { now = new Date() } = {}) {
    const L = layoutOf(userDir);
    const stamp = now.toISOString().replace(/[:.]/g, "-");
    const backupRoot = path.join(L.trashDir, `legacy-layout-${stamp}`);
    const ops = [];
    const conflicts = [];
    const add = (id, from, to) => addMove(ops, conflicts, id, from, to);

    add("secrets.json", path.join(userDir, "secrets.json"), L.secretsJson);
    add(".secret-key", path.join(userDir, ".secret-key"), L.secretKey);
    add("auth.json", path.join(userDir, "auth.json"), L.webAuth);
    add("codex-auth.json", path.join(userDir, "codex-auth.json"), path.join(L.secretsDir, "codex-auth.json"));
    add("grok-auth.json", path.join(userDir, "grok-auth.json"), path.join(L.secretsDir, "grok-auth.json"));
    add("github-copilot-auth.json", path.join(userDir, "github-copilot-auth.json"), path.join(L.secretsDir, "github-copilot-auth.json"));

    let settingsData = null;
    let invalidSettings = false;
    try {
        settingsData = planSettingsTransform(userDir);
    } catch (err) {
        if (!(err instanceof MigrationError) || err.code !== "invalid_settings") throw err;
        invalidSettings = true;
        addMove(ops, conflicts, "config.json.invalid", path.join(userDir, "config.json"), path.join(backupRoot, "config.invalid.json"));
    }
    if (settingsData) {
        const src = path.join(userDir, "config.json");
        if (exists(L.settings)) conflicts.push(`destination exists: ${L.settings} (from ${src})`);
        else ops.push({ type: "settings", id: "config.json", from: src, to: L.settings, data: settingsData });
    }

    add("agents.json", path.join(userDir, "agents.json"), L.agentsJson);
    add("groups.json", path.join(userDir, "groups.json"), L.groupsJson);
    add("mcp.json", path.join(userDir, "mcp.json"), L.mcpJson);
    add("notices.json", path.join(userDir, "notices.json"), path.join(L.stateDir, "notices.json"));
    add("todos.json", path.join(userDir, "todos.json"), L.todosJson);
    const legacyTodos = legacyAgentTodosPlan(L);
    if (legacyTodos.agents.length) {
        if (exists(L.todosJson)) conflicts.push(`destination exists: ${L.todosJson} (from legacy agent todos)`);
        else ops.push({ type: "create", id: "todos.json", to: L.todosJson, data: legacyTodos.store });
        for (const item of legacyTodos.agents) {
            addMove(ops, conflicts, `legacy-todos/${item.agentId}`, item.file, path.join(backupRoot, "legacy-todos", `${item.agentId}.json`));
        }
    }
    add("memory.md", path.join(userDir, "memory.md"), L.sharedMemory);
    planStateFilesMigration(userDir, L, ops, conflicts);
    planWebPushMigration(userDir, L, backupRoot, ops, conflicts);
    planLegacyTempMigration(userDir, L, ops, conflicts);

    add("session", path.join(userDir, "session"), L.sessionDir);
    add("camofox", path.join(userDir, "camofox"), L.camofoxDir);
    add("avatars", path.join(userDir, "avatars"), L.avatarsDir);
    planDreamsMigration(userDir, L, ops, conflicts);

    for (const name of ["uploads", ".agents", "scheduling.json", "approved.json"]) {
        const src = path.join(userDir, name);
        if (exists(src)) add(name, src, path.join(backupRoot, name));
    }

    if (conflicts.length) throw new MigrationError("migration_conflict", conflicts.join("; "));
    return { userDir, backupRoot, ops, invalidSettings };
}

function ensureDirTracked(dir, createdDirs) {
    if (exists(dir)) return;
    const missing = [];
    let current = dir;
    while (current && current !== path.dirname(current) && !exists(current)) {
        missing.push(current);
        current = path.dirname(current);
    }
    fs.mkdirSync(dir, { recursive: true });
    for (const item of missing.reverse()) createdDirs.push(item);
}

function vaultKey(L) {
    try {
        const hex = fs.readFileSync(L.secretKey, "utf8").trim();
        if (/^[0-9a-f]{64}$/.test(hex)) return { key: Buffer.from(hex, "hex"), original: null };
    } catch {
        // 새 키를 만든다
    }
    const key = crypto.randomBytes(32);
    return { key, original: null, content: `${key.toString("hex")}\n` };
}

function encryptValue(key, plain) {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
    const data = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
    return { iv: iv.toString("base64"), tag: cipher.getAuthTag().toString("base64"), data: data.toString("base64") };
}

function migrateProviderKeys(L, settings, journal) {
    const providers = [];
    if (Array.isArray(settings.providerProfiles)) {
        for (const profile of settings.providerProfiles) {
            if (profile?.provider && typeof profile.provider === "object" && !Array.isArray(profile.provider)) providers.push(profile.provider);
        }
    }
    const hasPlain = providers.some((provider) => Object.hasOwn(provider, "apiKey"));
    if (!hasPlain) return;

    let keyState = null;
    const secretsOriginal = exists(L.secretsJson) ? fs.readFileSync(L.secretsJson) : null;
    let secrets = null;
    const readSecrets = () => {
        if (secrets) return secrets;
        try {
            const raw = JSON.parse(fs.readFileSync(L.secretsJson, "utf8"));
            secrets = {
                version: 2,
                secrets: raw?.secrets && typeof raw.secrets === "object" && !Array.isArray(raw.secrets) ? { ...raw.secrets } : {},
            };
        } catch {
            secrets = { version: 2, secrets: {} };
        }
        return secrets;
    };
    const refByValue = new Map();
    for (const provider of providers) {
        if (!Object.hasOwn(provider, "apiKey")) continue;
        const rawValue = provider.apiKey;
        delete provider.apiKey;
        if (typeof rawValue !== "string" || rawValue === "") continue;
        if (!refByValue.has(rawValue)) {
            if (!keyState) {
                keyState = vaultKey(L);
                if (keyState.content) {
                    const keyFileExisted = exists(L.secretKey);
                    const keyOriginal = keyFileExisted ? fs.readFileSync(L.secretKey) : null;
                    journal.push({ type: "restore-content", path: L.secretKey, original: keyOriginal });
                    writeFileAtomic(L.secretKey, keyState.content, { mode: 0o600 });
                }
            }
            const store = readSecrets();
            const id = `provider-${crypto.randomUUID()}`;
            store.secrets[id] = {
                internal: true,
                ...encryptValue(keyState.key, rawValue),
                updatedAt: new Date().toISOString(),
            };
            refByValue.set(rawValue, id);
        }
        if (!provider.apiKeyRef) provider.apiKeyRef = refByValue.get(rawValue);
    }
    if (refByValue.size > 0) {
        const store = readSecrets();
        journal.push({ type: "restore-content", path: L.secretsJson, original: secretsOriginal });
        writeJsonAtomic(L.secretsJson, store, { mode: 0o600 });
    }
}

function undoRename(entry) {
    if (exists(entry.to) && !exists(entry.from)) fs.renameSync(entry.to, entry.from);
}

function undoSettings(entry) {
    if (exists(entry.to) && !exists(entry.from)) fs.renameSync(entry.to, entry.from);
    if (entry.original) fs.writeFileSync(entry.from, entry.original);
}

function undoWebPush(entry) {
    if (exists(entry.to)) fs.rmSync(entry.to, { force: true });
    if (exists(entry.backup) && !exists(entry.from)) fs.renameSync(entry.backup, entry.from);
}

function undoRestoreContent(entry) {
    if (entry.original == null) {
        if (exists(entry.path)) fs.rmSync(entry.path, { force: true });
        return;
    }
    writeFileAtomic(entry.path, entry.original, { mode: 0o600 });
}

function undoRmdir(entry) {
    if (!exists(entry.path)) fs.mkdirSync(entry.path, { recursive: true });
}

function rollbackEntry(entry) {
    try {
        if (entry.type === "rename") undoRename(entry);
        else if (entry.type === "settings") undoSettings(entry);
        else if (entry.type === "webpush") undoWebPush(entry);
        else if (entry.type === "restore-content") undoRestoreContent(entry);
        else if (entry.type === "rmdir") undoRmdir(entry);
    } catch {
        // 이미 복구된 항목은 건너뛴다
    }
}

function removeCreatedDirs(createdDirs) {
    for (const dir of createdDirs.reverse()) {
        try {
            if (isDir(dir) && fs.readdirSync(dir).length === 0) fs.rmdirSync(dir);
        } catch {
            // 비어 있지 않으면 남긴다
        }
    }
}

function rollbackJournal(journal, createdDirs) {
    for (const entry of journal.reverse()) rollbackEntry(entry);
    removeCreatedDirs(createdDirs);
}

function applySystemOp(op, L, journal, createdDirs) {
    if (op.type === "move") {
        ensureDirTracked(path.dirname(op.to), createdDirs);
        fs.renameSync(op.from, op.to);
        journal.push({ type: "rename", from: op.from, to: op.to });
        return;
    }
    if (op.type === "settings") {
        const original = fs.readFileSync(op.from);
        const data = op.data ? JSON.parse(JSON.stringify(op.data)) : JSON.parse(original.toString("utf8"));
        ensureDirTracked(path.dirname(op.to), createdDirs);
        fs.renameSync(op.from, op.to);
        journal.push({ type: "settings", from: op.from, to: op.to, original });
        migrateProviderKeys(L, data, journal);
        writeJsonAtomic(op.to, data, { mode: 0o600 });
        return;
    }
    if (op.type === "create") {
        ensureDirTracked(path.dirname(op.to), createdDirs);
        journal.push({ type: "restore-content", path: op.to, original: null });
        writeJsonAtomic(op.to, op.data, { mode: 0o600 });
        return;
    }
    if (op.type === "webpush") {
        ensureDirTracked(path.dirname(op.backup), createdDirs);
        ensureDirTracked(path.dirname(op.to), createdDirs);
        fs.renameSync(op.from, op.backup);
        journal.push({ type: "webpush", from: op.from, to: op.to, backup: op.backup });
        const doc = { ...op.data, updatedAt: new Date().toISOString() };
        writeJsonAtomic(op.to, doc, { mode: 0o600 });
        return;
    }
    if (op.type === "rmdir" && isDir(op.path) && fs.readdirSync(op.path).length === 0) {
        fs.rmdirSync(op.path);
        journal.push({ type: "rmdir", path: op.path });
    }
}

export function applySystemMigration(userDir, plan = planSystemMigration(userDir)) {
    const L = layoutOf(userDir);
    const journal = [];
    const createdDirs = [];
    try {
        for (const op of plan.ops) applySystemOp(op, L, journal, createdDirs);
    } catch (err) {
        rollbackJournal(journal, createdDirs);
        if (err instanceof MigrationError) throw err;
        throw new MigrationError("migration_failed", err?.message || String(err));
    }
    return { ok: true, moved: plan.ops.map((op) => op.id), backupRoot: plan.backupRoot, invalidSettings: Boolean(plan.invalidSettings) };
}
