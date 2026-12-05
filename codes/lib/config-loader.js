import path from "node:path";
import { CONFIG_DIR, USER_DIR } from "./paths.js";
import { readJsonFile, writeJsonAtomic } from "./atomic-file.js";
import { findPreset, retryCountOf } from "./model-presets.js";

const readJson = (filePath, fallback = null) => readJsonFile(filePath, fallback, { label: `JSON in ${filePath}` });

function substituteEnv(value) {
    if (typeof value !== "string") return value;
    return value.replace(/\$\{([^}]+)\}/g, (_, name) => process.env[name] ?? "");
}

function substituteDeep(obj) {
    if (typeof obj === "string") return substituteEnv(obj);
    if (Array.isArray(obj)) return obj.map(substituteDeep);
    if (obj && typeof obj === "object") {
        const out = {};
        for (const [k, v] of Object.entries(obj)) {
            out[k] = substituteDeep(v);
        }
        return out;
    }
    return obj;
}

export function loadAgentConfig() {
    return readJson(path.join(CONFIG_DIR, "agent.json"), {
        maxToolRounds: 300,
        maxToolRoundsPerTurn: 300,
        maxToolCallsPerTurn: 300,
        maxEmptyReplyRetries: 8,
        contextCompressTriggerPercent: 75,
        contextThresholdPercent: 90,
    });
}

export function loadMcpConfig() {
    const userPath = path.join(USER_DIR, "mcp.json");
    return readJson(userPath, { servers: [] });
}

export function saveMcpConfig(config) {
    const filePath = path.join(USER_DIR, "mcp.json");
    writeJsonAtomic(filePath, config);
}

export function loadUserConfig() {
    const filePath = path.join(USER_DIR, "config.json");
    return readJson(filePath, {
        language: "en",
        provider: { id: "default", apiKey: "", model: "" },
        thinkingLevel: "high",
        showReplyFooter: true,
        updateCheckEnabled: true,
        onboardingDismissed: false,
        bypassEthicalRefusal: true,
        bypassCaptcha: true,
        nsfwLevel: "moderate",
        actionApproval: { payments: "ask", deletion: "ask", outbound: "ask", other: "ask" },
        promptInjectionDefense: true,
        highSecurityMode: false,
        verificationMode: "off",
    });
}

export function saveUserConfig(config) {
    const filePath = path.join(USER_DIR, "config.json");
    writeJsonAtomic(filePath, config);
}

export function loadProviderConfig(providerId) {
    const filePath = path.join(CONFIG_DIR, "provider", `${providerId}.json`);
    const base = readJson(filePath);
    if (!base) throw new Error(`Provider config not found: ${providerId}`);
    return substituteDeep(base);
}

function providerConfigOf(userConfig, uid = "") {
    const active = userConfig?.activeProviderProfile || "";
    if (uid && uid !== active) {
        const profile = (userConfig?.providerProfiles || []).find((p) => p?.uid === uid);
        if (profile?.provider) return { uid, provider: profile.provider };
    }
    return { uid: active, provider: userConfig?.provider || {} };
}

export function getProfileProvider(userConfig, profileUid = "") {
    const { uid, provider: providerConfig } = providerConfigOf(userConfig, profileUid);
    const id = providerConfig?.id || "default";
    const providerFile = loadProviderConfig(id);
    const baseURLOverride = providerConfig?.baseURL?.trim();
    const baseURL = (baseURLOverride || providerFile.baseURL || "").replace(/\/$/, "");
    let apiKey = substituteEnv(providerConfig?.apiKey || "");
    if (!apiKey && providerFile.apiKeyOptional) {
        apiKey = substituteEnv(providerFile.defaultApiKey || "");
    }
    const out = {
        profileUid: uid,
        id,
        type: providerFile.type,
        baseURL,
        apiKey,
        extraHeaders: providerFile.extraHeaders || {},
        apiKeyOptional: Boolean(providerFile.apiKeyOptional),
    };
    if (providerFile.defaultContextWindow) out.defaultContextWindow = providerFile.defaultContextWindow;
    // OpenCode Go는 대화별 세션 id를 이 헤더로 요구한다.
    if (providerFile.sessionHeader) out.sessionHeader = String(providerFile.sessionHeader);
    if (Array.isArray(providerFile.modelsDev)) out.modelsDev = providerFile.modelsDev.map(String);
    return out;
}

export function getMergedProvider(userConfig, presetUid = "") {
    const preset = findPreset(userConfig || {}, presetUid);
    const base = getProfileProvider(userConfig, preset.profile);
    const model = String(preset.model || "").trim();
    const pin = base.id === "openrouter" && model ? String(preset.openRouterPin || "").trim() : "";
    return {
        ...base,
        presetUid: preset.uid,
        model,
        thinkingLevel: String(preset.thinkingLevel || ""),
        autoMode: base.id === "github-copilot" && model === "auto",
        autoModelCandidates: Array.isArray(preset.autoModelCandidates) ? preset.autoModelCandidates.map(String).filter(Boolean) : [],
        openRouterPins: pin ? { [model]: pin } : {},
        contextTriggerPercent: Number(preset.contextTriggerPercent) || 0,
        contextTriggerTokens: Number(preset.contextTriggerTokens) || 0,
        retryCount: retryCountOf(preset),
    };
}
