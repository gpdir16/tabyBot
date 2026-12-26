import { AVATAR_COLORS, agentBackgroundEnabled, agentColor, listAgents } from "../../agents-store.js";
import { listMemberSessionKeys } from "../../groups-store.js";
import * as conversationsStore from "../conversations.js";
import fs from "node:fs";
import path from "node:path";
import { CODES_DIR } from "../../paths.js";
import { getMergedProvider, getProfileProvider, loadProviderConfig, loadUserConfig, saveUserConfig } from "../../config-loader.js";
import { applyConfiguredTimeZone } from "../../process-timezone.js";
import {
    addPreset,
    applyPresetPatch,
    defaultPreset,
    ensurePresets,
    findPreset,
    presetsOf,
    presetsUsingProfile,
    removePreset,
    RETRY_COUNT_OPTIONS,
    retryCountOf,
} from "../../model-presets.js";
import { createInternalSecret, deleteInternalSecret } from "../../secrets/store.js";
import { isOpenRouterAlias, resolvedOpenRouterModel } from "../../llm/openrouter-aliases.js";
import { ensureModelMeta, loadModelMeta } from "../../llm/model-meta.js";
import { getProviderThinkingMeta, normalizeThinkingLevel, thinkingLevelLabel } from "../../thinking-levels.js";
import {
    ACTION_APPROVAL_MODES,
    CONTEXT_TRIGGER_PRESETS,
    NSFW_LEVELS,
    VERIFICATION_MODES,
    getCompressOnModelChange,
    getContextTriggerPercent,
    normalizeActionApproval,
    normalizeNsfwLevel,
    normalizeVerificationMode,
} from "../../user-settings.js";
import { compressBotSessions } from "../../agent/summarize.js";
import { DEFAULT_CONTEXT_TRIGGER_TOKENS } from "../../agent/context.js";
import { loadChatHistory, replaceChatHistoryAfterCompression } from "../../agent/chat-history.js";
import { isAgentSessionRunning } from "../../agent/session.js";
import { stopConversation } from "../turns.js";
import { trackTask } from "../tasks.js";
import { applySelfImprovementPatch, getDreamingConfig, getProactiveConfig, getReviewConfig } from "../../self-improvement.js";
import { emit } from "../bus.js";
import { t as i18nT } from "../../i18n.js";
import { defaultTimeZone, isValidTimeZone } from "../../scheduling/time.js";
import { fetchOpenRouterProviders, fetchProviderModelsDetailed } from "../../llm/models.js";
import { cacheKeepAliveSummary, normalizeCacheKeepAlive } from "../../llm/cache-keepalive.js";
import { usageSummary } from "../../llm/usage-log.js";
import { fetchGithubCopilotRoutingModels } from "../../llm/github-copilot-client.js";
import { startDreamingScheduler } from "../../dreaming/scheduler.js";
import { restartUpdateScheduler } from "../../update/scheduler.js";
import {
    activateProfile,
    activeProfile,
    addProfile,
    ensureProfiles,
    normalizeProfileName,
    removeProfile,
    uniqueProfileName,
} from "../../provider-profiles.js";

export function publicAgent(a) {
    const meta = conversationsStore.getConversationMeta(a.uuid);
    return {
        id: a.id,
        uuid: a.uuid,
        name: a.name,
        persona: a.persona,
        personaMode: a.personaMode === "roleplay" ? "roleplay" : "default",
        personaDetails: a.personaDetails || "",
        verificationMode: VERIFICATION_MODES.includes(a.verificationMode) ? a.verificationMode : "",
        modelPreset: a.modelPreset || "",
        model: a.model || "",
        thinkingLevel: a.thinkingLevel || "",
        color: a.color || agentColor(a.id),
        colorChoice: a.color || "",
        backgroundTasks: agentBackgroundEnabled(a),
        folder: a.folder || "",
        avatar: a.avatar || "",
        createdAt: a.createdAt ?? null,
        preview: typeof meta?.preview === "string" ? meta.preview : "",
    };
}

const PROVIDER_LABELS = {
    default: "OpenAI",
    openrouter: "OpenRouter",
    "vercel-ai-gateway": "Vercel AI Gateway",
    grok: "Grok OAuth",
    codex: "Codex OAuth (ChatGPT Plus/Pro)",
    "github-copilot": "GitHub Copilot OAuth",
    claude: "Claude OAuth (Pro/Max)",
    ollama: "Ollama (local)",
    "ollama-cloud": "Ollama Cloud",
    synthetic: "Synthetic",
    upstage: "Upstage",
    zenmux: "ZenMux",
    orcarouter: "OrcaRouter",
    "opencode-go": "OpenCode Go",
};

function providerPresets() {
    const dir = path.join(CODES_DIR, "config", "provider");
    let files = [];
    try {
        files = fs.readdirSync(dir).filter((f) => f.endsWith(".json"));
    } catch {
        return [{ id: "custom", label: "Custom API URL", type: "openai-compatible", baseURL: null, apiKeyOptional: false, needsBaseURL: true }];
    }
    const byId = new Map(
        files
            .map((f) => {
                try {
                    const p = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
                    return [
                        p.id || f.replace(/\.json$/, ""),
                        {
                            id: p.id || f.replace(/\.json$/, ""),
                            label: PROVIDER_LABELS[p.id] || p.id,
                            type: p.type || "openai-compatible",
                            baseURL: p.baseURL || null,
                            apiKeyOptional: Boolean(p.apiKeyOptional),
                            needsBaseURL: Boolean(p.needsBaseURL),
                            keysUrl: p.keysUrl || null,
                        },
                    ];
                } catch {
                    return null;
                }
            })
            .filter(Boolean),
    );
    const presets = [
        "default",
        "openrouter",
        "vercel-ai-gateway",
        "orcarouter",
        "synthetic",
        "ollama",
        "ollama-cloud",
        "zenmux",
        "upstage",
        "opencode-go",
        "codex",
        "grok",
        "github-copilot",
        "claude",
    ]
        .map((id) => byId.get(id))
        .filter(Boolean);
    presets.push({ id: "custom", label: "Custom API URL", type: "openai-compatible", baseURL: null, apiKeyOptional: false, needsBaseURL: true });
    return presets;
}

const CUSTOM_LABEL = "Custom API URL";

function isCustomProvider(provider) {
    if ((provider?.id || "default") !== "default" || !provider?.baseURL) return false;
    try {
        return provider.baseURL.replace(/\/$/, "") !== String(loadProviderConfig("default").baseURL || "").replace(/\/$/, "");
    } catch {
        return true;
    }
}

function profileLabel(profile) {
    if (profile.custom) return CUSTOM_LABEL;
    const id = profile.provider?.id || "default";
    return PROVIDER_LABELS[id] || id;
}

function profileDefaultName(profile) {
    if (profile.custom && profile.provider?.baseURL) {
        try {
            return new URL(profile.provider.baseURL).host;
        } catch {
            // 주소가 아니면 이름으로 표시한다
        }
    }
    return profileLabel(profile);
}

const PROFILE_HELPERS = { isCustom: isCustomProvider, labelOf: profileDefaultName };

function profileProviderSafe(config, uid) {
    try {
        return getProfileProvider(config, uid);
    } catch {
        return null;
    }
}

function publicProfiles(config) {
    return config.providerProfiles.map((p) => {
        const base = profileProviderSafe(config, p.uid);
        const source = p.provider || {};
        return {
            uid: p.uid,
            name: p.name,
            providerId: p.custom ? "custom" : base?.id || source.id || "default",
            id: base?.id || source.id || "default",
            label: profileLabel(p),
            type: base?.type || "openai-compatible",
            baseURL: source.baseURL || base?.baseURL || "",
            apiKeySet: Boolean(base?.apiKey),
            presets: presetsUsingProfile(config, p.uid),
        };
    });
}

function thinkingLevelsOf(providerId, language) {
    const meta = getProviderThinkingMeta(providerId);
    const levels = meta.levels.length ? meta.levels : ["off", "low", "medium", "high"];
    return levels.map((value) => ({ value, label: thinkingLevelLabel(language || "en", value) }));
}

function publicPresets(config) {
    const def = defaultPreset(config);
    return presetsOf(config).map((p) => {
        let merged = null;
        try {
            merged = getMergedProvider(config, p.uid);
        } catch {
            // 프로바이더를 읽지 못하면 이름 없이 표시한다
        }
        const providerId = merged?.id || "default";
        return {
            uid: p.uid,
            name: p.name || "",
            profile: merged?.profileUid || p.profile || "",
            providerId,
            model: p.model || "",
            thinkingLevel: normalizeThinkingLevel(p.thinkingLevel, providerId),
            openRouterPin: providerId === "openrouter" ? p.openRouterPin || "" : "",
            autoModelCandidates: Array.isArray(p.autoModelCandidates) ? p.autoModelCandidates : [],
            contextTriggerPercent: Number(p.contextTriggerPercent) || 0,
            contextTriggerTokens: Number(p.contextTriggerTokens) || 0,
            retryCount: retryCountOf(p),
            isDefault: p.uid === def.uid,
            cacheKeepAlive: merged ? cacheKeepAliveSummary(merged, config) : null,
        };
    });
}

let sessionCompressInFlight = false;

async function runSessionCompression(chatIds = null) {
    if (sessionCompressInFlight) return null;
    sessionCompressInFlight = true;
    emit({ type: "sessions_compress", running: true });
    try {
        return await trackTask("session_compress", (progress) => compressBotSessions(chatIds, progress));
    } finally {
        sessionCompressInFlight = false;
        emit({ type: "sessions_compress", running: false });
    }
}

let sessionRestartInFlight = false;
const RESTART_STOP_WAIT_MS = 60_000;

async function waitForStop(chatId) {
    const deadline = Date.now() + RESTART_STOP_WAIT_MS;
    while (isAgentSessionRunning(chatId)) {
        if (Date.now() > deadline) return false;
        await new Promise((resolve) => setTimeout(resolve, 200));
    }
    return true;
}

async function restartBotSessions() {
    const result = { restarted: 0, skipped: 0, failed: 0 };
    const keys = [
        ...listAgents()
            .map((a) => a.uuid)
            .filter(Boolean),
        ...listMemberSessionKeys(),
    ];
    for (const chatId of keys) {
        try {
            const running = stopConversation(chatId);
            if (running && !(await waitForStop(chatId))) {
                result.failed += 1;
                continue;
            }
            if (!running && !loadChatHistory(chatId).length) {
                result.skipped += 1;
                continue;
            }
            if (replaceChatHistoryAfterCompression(chatId, [], "", { reason: "manual_restart" })) result.restarted += 1;
            else result.skipped += 1;
        } catch (err) {
            console.warn(`tabyBot: session restart failed for ${chatId}:`, err?.message || err);
            result.failed += 1;
        }
    }
    return result;
}

function buildSettingsPayload() {
    const config = loadUserConfig();
    ensureProfiles(config, PROFILE_HELPERS);
    let merged = null;
    try {
        merged = getMergedProvider(config);
    } catch {
        // 프로바이더를 읽지 못하면 기본값으로 넘어간다
    }
    const pid = merged?.id || "default";
    const presets = providerPresets();
    if (!presets.some((p) => p.id === pid)) {
        presets.push({
            id: pid,
            label: PROVIDER_LABELS[pid] || pid,
            type: "openai-compatible",
            baseURL: null,
            apiKeyOptional: false,
            needsBaseURL: true,
        });
    }
    const profiles = publicProfiles(config);
    const defaultProfile = profiles.find((p) => p.uid === merged?.profileUid);
    const thinkingLevelsByProvider = {};
    for (const p of profiles) thinkingLevelsByProvider[p.id] ??= thinkingLevelsOf(p.id, config.language);
    return {
        language: config.language || "en",
        languages: ["en", "ko", "ja"],
        timezone: config.timezone || "",
        serverTimezone: defaultTimeZone(),
        thinkingLevel: normalizeThinkingLevel(merged?.thinkingLevel, pid),
        thinkingLevels: thinkingLevelsOf(pid, config.language),
        thinkingLevelsByProvider,
        showReplyFooter: config.showReplyFooter !== false, // 레거시 필드: 이전 클라이언트 호환용
        updateCheckEnabled: config.updateCheckEnabled !== false,
        transportEncryption: config.transportEncryption === true,
        userTodosEnabled: config.userTodosEnabled !== false,
        allTabExcludesFoldered: config.allTabExcludesFoldered === true,
        foldersInList: config.foldersInList === true,
        onboardingDismissed: config.onboardingDismissed === true,
        nsfwLevel: normalizeNsfwLevel(config.nsfwLevel),
        nsfwLevels: NSFW_LEVELS,
        actionApproval: normalizeActionApproval(config.actionApproval),
        actionApprovalModes: ACTION_APPROVAL_MODES,
        bypassEthicalRefusal: config.bypassEthicalRefusal !== false,
        bypassCaptcha: config.bypassCaptcha !== false,
        promptInjectionDefense: config.promptInjectionDefense !== false,
        highSecurityMode: config.highSecurityMode === true,
        verificationMode: normalizeVerificationMode(config.verificationMode),
        verificationModes: VERIFICATION_MODES,
        contextTriggerPercent: getContextTriggerPercent(config),
        contextTriggerOptions: CONTEXT_TRIGGER_PRESETS,
        contextTriggerTokensDefault: DEFAULT_CONTEXT_TRIGGER_TOKENS,
        retryCountOptions: RETRY_COUNT_OPTIONS,
        compressOnModelChange: getCompressOnModelChange(config),
        sessionsCompressing: sessionCompressInFlight,
        contextWindow: loadModelMeta().contextWindow || 128000,
        provider: {
            id: pid,
            label: PROVIDER_LABELS[pid] || pid,
            custom: defaultProfile?.providerId === "custom",
            type: merged?.type || "openai-compatible",
            baseURL: merged?.baseURL || "",
            model: merged?.model || "",
            apiKeySet: Boolean(merged?.apiKey),
            autoMode: Boolean(merged?.autoMode),
        },
        cacheKeepAlive: merged ? cacheKeepAliveSummary(merged, config) : null,
        usage: usageSummary(),
        providers: presets,
        profiles,
        modelPresets: publicPresets(config),
        defaultModelPreset: defaultPreset(config).uid,
        agents: listAgents().map(publicAgent),
        agentColors: AVATAR_COLORS,
        selfImprovement: {
            dreaming: getDreamingConfig(),
            review: getReviewConfig(),
            proactive: getProactiveConfig(),
        },
    };
}

export function askSessionCompression(lang, chatIds = null) {
    const action = { kind: "compress_sessions" };
    if (Array.isArray(chatIds) && chatIds.length) action.chatIds = chatIds;
    emit({ type: "notice", level: "info", text: i18nT("sessions_compress_ask", lang), action });
}

const LANGUAGES = ["en", "ko", "ja"];
const BOOLEAN_FIELDS = [
    "showReplyFooter",
    "updateCheckEnabled",
    "allTabExcludesFoldered",
    "foldersInList",
    "onboardingDismissed",
    "compressOnModelChange",
    "userTodosEnabled",
    "bypassEthicalRefusal",
    "bypassCaptcha",
    "promptInjectionDefense",
    "highSecurityMode",
    "transportEncryption",
];
const MAX_AUTO_MODEL_CANDIDATES = 30;

function applyGeneralFields(config, patch) {
    if (patch.language !== undefined) {
        if (!LANGUAGES.includes(patch.language)) return "invalid_language";
        config.language = patch.language;
    }
    if (patch.thinkingLevel !== undefined) {
        ensurePresets(config);
        defaultPreset(config).thinkingLevel = normalizeThinkingLevel(patch.thinkingLevel, getMergedProvider(config).id);
    }
    for (const field of BOOLEAN_FIELDS) {
        if (patch[field] !== undefined) config[field] = Boolean(patch[field]);
    }
    if (patch.timezone !== undefined) {
        const tz = String(patch.timezone || "").trim();
        if (tz && !isValidTimeZone(tz)) return "invalid_timezone";
        if (tz) config.timezone = tz;
        else delete config.timezone;
    }
    if (patch.nsfwLevel !== undefined) config.nsfwLevel = normalizeNsfwLevel(patch.nsfwLevel);
    if (patch.actionApproval !== undefined) {
        if (typeof patch.actionApproval !== "object" || Array.isArray(patch.actionApproval)) return "invalid_action_approval";
        config.actionApproval = normalizeActionApproval({ ...config.actionApproval, ...patch.actionApproval });
    }
    if (patch.verificationMode !== undefined) {
        if (!VERIFICATION_MODES.includes(patch.verificationMode)) return "invalid_verification_mode";
        config.verificationMode = patch.verificationMode;
    }
    if (patch.cacheKeepAlive !== undefined) applyCacheKeepAlive(config, patch);
    return null;
}

function applyCacheKeepAlive(config, patch) {
    const preset = findPreset(config, String(patch.cacheKeepAlivePreset || ""));
    let legacyKey = "default";
    try {
        legacyKey = getMergedProvider(config, preset.uid).id;
    } catch {
        // 프로바이더를 읽지 못하면 기본 키로 넘어간다
    }
    const all = { ...config.cacheKeepAlive };
    const value = normalizeCacheKeepAlive(patch.cacheKeepAlive);
    if (value) all[preset.uid] = value;
    else if (all[legacyKey] !== undefined) all[preset.uid] = { mode: "auto" };
    else delete all[preset.uid];
    if (Object.keys(all).length) config.cacheKeepAlive = all;
    else delete config.cacheKeepAlive;
}

function normalizeCandidates(list) {
    return [
        ...new Set(
            list
                .map(String)
                .map((id) => id.trim())
                .filter(Boolean),
        ),
    ].slice(0, MAX_AUTO_MODEL_CANDIDATES);
}

function removeUnusedSecretRef(config, ref) {
    if (!ref) return;
    for (const profile of config.providerProfiles || []) {
        if (profile?.provider?.apiKeyRef === ref) return;
    }
    deleteInternalSecret(ref);
}

function applyProviderFields(provider, providerPatch) {
    const prevId = provider.id || "default";
    let providerChanged = false;
    const staleRefs = new Set();
    if (providerPatch.id !== undefined) {
        const requestedId = String(providerPatch.id).trim() || "default";
        const custom = requestedId === "custom";
        const id = custom ? "default" : requestedId;
        if (custom || id !== prevId) {
            providerChanged = true;
            delete provider.baseURL;
        }
        provider.id = id;
    }
    if (providerPatch.baseURL !== undefined) {
        const url = String(providerPatch.baseURL || "")
            .trim()
            .replace(/\/+$/, "")
            .replace(/\/(?:chat\/completions|completions|models|responses)$/i, "");
        if (url) provider.baseURL = url;
        else delete provider.baseURL;
    }
    if (providerPatch.apiKey !== undefined) {
        const key = String(providerPatch.apiKey ?? "");
        const prevRef = typeof provider.apiKeyRef === "string" ? provider.apiKeyRef : "";
        if (key !== "") {
            provider.apiKeyRef = createInternalSecret(key);
            if (prevRef) staleRefs.add(prevRef);
            delete provider.apiKey;
        } else if (providerPatch.clearApiKey === true) {
            if (prevRef) staleRefs.add(prevRef);
            delete provider.apiKeyRef;
            delete provider.apiKey;
        }
    }
    if (provider.apiKey !== undefined) {
        const plain = String(provider.apiKey ?? "");
        const prevRef = typeof provider.apiKeyRef === "string" ? provider.apiKeyRef : "";
        delete provider.apiKey;
        if (plain) {
            provider.apiKeyRef = createInternalSecret(plain);
            if (prevRef) staleRefs.add(prevRef);
        }
    }
    return { providerChanged, staleRefs };
}

function applyProviderPatch(config, providerPatch) {
    ensurePresets(config);
    const preset = defaultPreset(config);
    if (preset.profile && preset.profile !== config.activeProviderProfile) activateProfile(config, preset.profile);
    preset.profile = config.activeProviderProfile;
    const profile = activeProfile(config);
    if (!profile) return { error: "unknown_profile" };
    if (!profile.provider || typeof profile.provider !== "object") profile.provider = { id: "default" };
    const { providerChanged, staleRefs } = applyProviderFields(profile.provider, providerPatch);
    if (providerPatch.id !== undefined) {
        if (String(providerPatch.id).trim() === "custom") profile.custom = true;
        else delete profile.custom;
    }
    for (const ref of staleRefs) removeUnusedSecretRef(config, ref);
    const providerId = profile.provider.id || "default";
    if (providerChanged) {
        preset.model = providerId === "github-copilot" ? "auto" : "";
        delete preset.openRouterPin;
        delete preset.autoModelCandidates;
        preset.thinkingLevel = normalizeThinkingLevel(preset.thinkingLevel, providerId);
    }
    if (providerPatch.model !== undefined) applyPresetPatch(preset, { model: providerPatch.model }, [preset.profile]);
    if (providerPatch.autoMode !== undefined) {
        if (providerPatch.autoMode) preset.model = "auto";
        else if (preset.model === "auto") preset.model = "";
    }
    if (providerPatch.openRouterProvider !== undefined) applyPresetPatch(preset, { openRouterPin: providerPatch.openRouterProvider }, []);
    if (providerPatch.autoModelCandidates !== undefined) {
        if (!Array.isArray(providerPatch.autoModelCandidates)) return { error: "invalid_auto_model_candidates" };
        applyPresetPatch(preset, { autoModelCandidates: normalizeCandidates(providerPatch.autoModelCandidates) }, []);
    }
    return { providerChanged };
}

function applySettingsPatch(config, patch) {
    const generalError = applyGeneralFields(config, patch);
    if (generalError) return { error: generalError };

    let selfImprovementChanged = false;
    if (patch.selfImprovement !== undefined) {
        config.selfImprovement = config.selfImprovement || {};
        const error = applySelfImprovementPatch(config.selfImprovement, patch.selfImprovement);
        if (error) return { error };
        selfImprovementChanged = true;
    }

    if (patch.provider !== undefined && typeof patch.provider === "object") {
        ensureProfiles(config, PROFILE_HELPERS);
        const result = applyProviderPatch(config, patch.provider);
        if (result.error) return { error: result.error };
        const profile = activeProfile(config);
        if (profile?.custom && !profile.named && patch.provider.baseURL !== undefined) {
            const others = config.providerProfiles.filter((p) => p !== profile);
            profile.name = uniqueProfileName(others, profileDefaultName(profile));
        }
    }

    return { selfImprovementChanged };
}

function defaultModelOf(config) {
    try {
        return getMergedProvider(config).model;
    } catch {
        return "";
    }
}

function afterModelSaved(config, prevModel, presetUid = "", chatIds = null) {
    let merged;
    try {
        merged = getMergedProvider(config, presetUid);
    } catch {
        return;
    }
    if (!merged.model || merged.model === prevModel) return;
    void ensureModelMeta(merged).catch((err) => console.error("tabyBot: model meta refresh failed:", err?.message || err));
    if (getCompressOnModelChange(config) && (!chatIds || chatIds.length)) askSessionCompression(config.language || "en", chatIds);
}

function chatsUsingPreset(config, uid) {
    const isDefault = defaultPreset(config).uid === uid;
    const known = new Set(presetsOf(config).map((p) => p.uid));
    return listAgents()
        .filter((a) => a.modelPreset === uid || (isDefault && !a.model && (!a.modelPreset || !known.has(a.modelPreset))))
        .map((a) => a.uuid)
        .filter(Boolean);
}

function loadEditableConfig() {
    const config = loadUserConfig();
    ensureProfiles(config, PROFILE_HELPERS);
    ensurePresets(config);
    return config;
}

function profileUids(config) {
    return config.providerProfiles.map((p) => p.uid);
}

function normalizePresetThinking(config, preset) {
    try {
        preset.thinkingLevel = normalizeThinkingLevel(preset.thinkingLevel, getMergedProvider(config, preset.uid).id);
    } catch {
        // 프로바이더를 읽지 못하면 추론 깊이는 그대로 둔다
    }
}

function registerProfileRoutes(router) {
    router.add("POST", "/api/provider-profiles", async (ctx) => {
        const body = await ctx.json().catch(() => ({}));
        const requested = String(body?.providerId || "").trim();
        if (!providerPresets().some((p) => p.id === requested)) return ctx.json400("unknown_provider");
        const config = loadEditableConfig();
        const custom = requested === "custom";
        const id = custom ? "default" : requested;
        const name = normalizeProfileName(body?.name);
        const profile = addProfile(config, {
            name: uniqueProfileName(config.providerProfiles, name || profileLabel({ custom, provider: { id } })),
            provider: { id },
            custom,
        });
        if (name) profile.named = true;
        saveUserConfig(config);
        ctx.json200({ ...buildSettingsPayload(), createdProfile: profile.uid });
    });

    router.add("PUT", "/api/provider-profiles/:uid", async (ctx) => {
        const body = await ctx.json().catch(() => ({}));
        const config = loadEditableConfig();
        const profile = config.providerProfiles.find((p) => p.uid === ctx.params.uid);
        if (!profile) return ctx.json404();
        if (body?.name !== undefined) {
            const others = config.providerProfiles.filter((p) => p !== profile);
            const name = normalizeProfileName(body.name);
            profile.name = uniqueProfileName(others, name || profileDefaultName(profile));
            if (name) profile.named = true;
            else delete profile.named;
        }
        if (body?.provider && typeof body.provider === "object") {
            const patch = { ...body.provider };
            delete patch.id;
            if (!profile.provider || typeof profile.provider !== "object") profile.provider = { id: "default" };
            const { staleRefs } = applyProviderFields(profile.provider, patch);
            for (const ref of staleRefs) removeUnusedSecretRef(config, ref);
            if (profile.custom && !profile.named && patch.baseURL !== undefined) {
                const others = config.providerProfiles.filter((p) => p !== profile);
                profile.name = uniqueProfileName(others, profileDefaultName(profile));
            }
        }
        saveUserConfig(config);
        ctx.json200(buildSettingsPayload());
    });

    router.add("DELETE", "/api/provider-profiles/:uid", (ctx) => {
        const config = loadEditableConfig();
        if (presetsUsingProfile(config, ctx.params.uid)) return ctx.json400("profile_in_use");
        const removedRefs = config.providerProfiles.find((p) => p.uid === ctx.params.uid)?.provider?.apiKeyRef || "";
        const removed = removeProfile(config, ctx.params.uid);
        if (removed.error === "not_found") return ctx.json404();
        if (removed.error) return ctx.json400(removed.error);
        if (removed.nextUid) {
            config.activeProviderProfile = removed.nextUid;
        }
        removeUnusedSecretRef(config, removedRefs);
        saveUserConfig(config);
        ctx.json200(buildSettingsPayload());
    });
}

function registerPresetRoutes(router) {
    router.add("POST", "/api/model-presets", async (ctx) => {
        const body = await ctx.json().catch(() => ({}));
        const config = loadEditableConfig();
        const profile = String(body?.profile || defaultPreset(config).profile || config.activeProviderProfile);
        const preset = addPreset(config, { profile });
        const error = applyPresetPatch(preset, { ...body, profile }, profileUids(config));
        if (error) return ctx.json400(error.error);
        normalizePresetThinking(config, preset);
        saveUserConfig(config);
        ctx.json200({ ...buildSettingsPayload(), createdPreset: preset.uid });
    });

    router.add("PUT", "/api/model-presets/:uid", async (ctx) => {
        const body = await ctx.json().catch(() => ({}));
        const config = loadEditableConfig();
        const preset = config.modelPresets.find((p) => p.uid === ctx.params.uid);
        if (!preset) return ctx.json404();
        const prevModel = getMergedProvider(config, preset.uid).model;
        const error = applyPresetPatch(preset, body || {}, profileUids(config));
        if (error) return ctx.json400(error.error);
        normalizePresetThinking(config, preset);
        saveUserConfig(config);
        afterModelSaved(config, prevModel, preset.uid, chatsUsingPreset(config, preset.uid));
        ctx.json200(buildSettingsPayload());
    });

    router.add("POST", "/api/model-presets/:uid/default", (ctx) => {
        const config = loadEditableConfig();
        if (!config.modelPresets.some((p) => p.uid === ctx.params.uid)) return ctx.json404();
        const prevModel = defaultModelOf(config);
        const before = new Set(chatsUsingPreset(config, defaultPreset(config).uid));
        config.defaultModelPreset = ctx.params.uid;
        saveUserConfig(config);
        afterModelSaved(config, prevModel, "", [...before]);
        ctx.json200(buildSettingsPayload());
    });

    router.add("DELETE", "/api/model-presets/:uid", (ctx) => {
        const config = loadEditableConfig();
        const removed = removePreset(config, ctx.params.uid);
        if (removed.error === "not_found") return ctx.json404();
        if (removed.error) return ctx.json400(removed.error);
        if (config.cacheKeepAlive?.[ctx.params.uid] !== undefined) {
            delete config.cacheKeepAlive[ctx.params.uid];
            if (!Object.keys(config.cacheKeepAlive).length) delete config.cacheKeepAlive;
        }
        saveUserConfig(config);
        ctx.json200(buildSettingsPayload());
    });
}

function modelsRequestProvider(config, body) {
    if (body.profile) {
        if (!(config.providerProfiles || []).some((p) => p.uid === body.profile)) return null;
        return getProfileProvider(config, String(body.profile));
    }
    if (!body.providerId && !body.baseURL && !body.apiKey) return getMergedProvider(config);
    const current = getMergedProvider(config);
    const requested = String(body.providerId || current.id || "default");
    const providerId = requested === "custom" ? "default" : requested;
    const base = loadProviderConfig(providerId);
    const rawKey = String(body.apiKey || "");
    const explicitBaseURL = body.baseURL !== undefined && String(body.baseURL).trim() !== "";
    const provider = {
        id: base.id || "custom",
        type: base.type,
        baseURL: String(body.baseURL || base.baseURL || "").replace(/\/$/, ""),
        apiKey: explicitBaseURL ? rawKey : rawKey.replace(/\$\{([^}]+)\}/g, (_, name) => process.env[name] ?? ""),
        extraHeaders: base.extraHeaders || {},
        apiKeyOptional: Boolean(base.apiKeyOptional),
    };
    if (base.defaultContextWindow) provider.defaultContextWindow = base.defaultContextWindow;
    if (base.modelsDev) provider.modelsDev = base.modelsDev;
    if (!provider.apiKey && !provider.apiKeyOptional && current.id === providerId && current.baseURL === provider.baseURL) {
        provider.apiKey = current.apiKey;
    }
    return provider;
}

export function registerSettingsRoutes(router) {
    router.add("GET", "/api/settings", (ctx) => {
        ctx.json200(buildSettingsPayload());
    });

    router.add("PUT", "/api/settings", async (ctx) => {
        const patch = await ctx.json();
        const config = loadUserConfig();
        const prevModel = defaultModelOf(config);

        const applied = applySettingsPatch(config, patch);
        if (applied.error) return ctx.json400(applied.error);

        saveUserConfig(config);
        if (patch.timezone !== undefined) applyConfiguredTimeZone(config.timezone);
        if (patch.updateCheckEnabled !== undefined) restartUpdateScheduler();
        if (applied.selfImprovementChanged || patch.timezone !== undefined) startDreamingScheduler();
        afterModelSaved(config, prevModel);
        ctx.json200(buildSettingsPayload());
    });

    registerProfileRoutes(router);
    registerPresetRoutes(router);

    router.add("POST", "/api/sessions/compress-all", async (ctx) => {
        const body = await ctx.json().catch(() => ({}));
        let chatIds = null;
        if (Array.isArray(body?.chatIds)) chatIds = body.chatIds.map(String).filter(Boolean).slice(0, 50);
        if (sessionCompressInFlight || sessionRestartInFlight) return ctx.json409("already_running");
        try {
            ctx.json200(await runSessionCompression(chatIds));
        } catch (err) {
            ctx.json400(err?.message || String(err));
        }
    });

    router.add("POST", "/api/sessions/restart-all", async (ctx) => {
        if (sessionCompressInFlight || sessionRestartInFlight) return ctx.json409("already_running");
        sessionRestartInFlight = true;
        try {
            ctx.json200(await restartBotSessions());
        } catch (err) {
            ctx.json400(err?.message || String(err));
        } finally {
            sessionRestartInFlight = false;
        }
    });

    router.add("GET", "/api/providers/openrouter/endpoints", async (ctx) => {
        const config = loadUserConfig();
        try {
            const profileUid = String(ctx.query.profile || "");
            if (profileUid && !(config.providerProfiles || []).some((p) => p.uid === profileUid)) return ctx.json404();
            const provider = profileUid ? getProfileProvider(config, profileUid) : getMergedProvider(config);
            if (provider.id !== "openrouter") return ctx.json400("not_openrouter");
            const model = String(ctx.query.model || provider.model || "").trim();
            const alias = isOpenRouterAlias(model);
            const resolved = alias ? resolvedOpenRouterModel(model) : "";
            const providers = alias && !resolved ? [] : await fetchOpenRouterProviders(provider, resolved || model);
            ctx.json200({ providers, alias, resolved });
        } catch (err) {
            ctx.json400(err?.message || String(err));
        }
    });

    router.add("POST", "/api/models/fetch", async (ctx) => {
        const body = await ctx.json().catch((err) => {
            if (err?.code === "BAD_JSON") throw err;
            return {};
        });
        const config = loadUserConfig();
        try {
            const provider = modelsRequestProvider(config, body || {});
            if (!provider) return ctx.json404();
            const { models, baseURL } = await fetchProviderModelsDetailed(provider, { useCache: false });
            let routingModels = [];
            if (provider.type === "github-copilot-oauth") {
                try {
                    routingModels = await fetchGithubCopilotRoutingModels();
                } catch {
                    // 라우팅 목록을 못 받으면 빈 목록으로 둔다
                }
            }
            const suggestedBaseURL = baseURL && baseURL !== provider.baseURL ? baseURL : undefined;
            ctx.json200({ models, routingModels, suggestedBaseURL });
        } catch (err) {
            ctx.json400(err?.message || String(err));
        }
    });
}
