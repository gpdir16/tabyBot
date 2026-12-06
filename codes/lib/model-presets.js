import crypto from "node:crypto";

const MAX_NAME = 60;
const MAX_MODEL = 200;
const MAX_PIN = 64;
const MAX_AUTO_MODEL_CANDIDATES = 30;
const MIN_CONTEXT_TRIGGER = 10;
const MAX_CONTEXT_TRIGGER = 95;

export function clampContextTriggerPercent(value) {
    return Math.min(MAX_CONTEXT_TRIGGER, Math.max(MIN_CONTEXT_TRIGGER, Math.round(Number(value))));
}

export const RETRY_COUNT_OPTIONS = [0, 1, 4, 8, 16, 32, 64];
const DEFAULT_RETRY_COUNT = 1;

export function retryCountOf(preset) {
    const n = Math.round(Number(preset?.retryCount));
    if (!Number.isFinite(n) || n < 0) return DEFAULT_RETRY_COUNT;
    return Math.min(RETRY_COUNT_OPTIONS[RETRY_COUNT_OPTIONS.length - 1], n);
}

const INITIAL_PRESET_UID = "initial";

function legacyPin(config, model) {
    const pins = config.provider?.openRouterPins;
    if (pins && typeof pins === "object" && pins[model]) return String(pins[model]);
    return String(config.provider?.openRouterProvider || "");
}

function initialPreset(config) {
    let model = String(config.provider?.model || "").trim();
    if (config.provider?.id === "github-copilot" && config.provider.autoMode !== false) model = "auto";
    const preset = {
        uid: INITIAL_PRESET_UID,
        name: "",
        profile: config.activeProviderProfile || "",
        model,
        thinkingLevel: String(config.thinkingLevel || ""),
    };
    const pin = model ? legacyPin(config, model) : "";
    if (pin) preset.openRouterPin = pin;
    if (Array.isArray(config.provider?.autoModelCandidates)) preset.autoModelCandidates = config.provider.autoModelCandidates.map(String);
    return preset;
}

export function presetsOf(config) {
    const list = Array.isArray(config?.modelPresets) ? config.modelPresets.filter((p) => p && typeof p === "object" && p.uid) : [];
    return list.length ? list : [initialPreset(config || {})];
}

export function defaultPreset(config) {
    const list = presetsOf(config);
    return list.find((p) => p.uid === config?.defaultModelPreset) || list[0];
}

export function findPreset(config, uid = "") {
    if (uid) {
        const found = presetsOf(config).find((p) => p.uid === uid);
        if (found) return found;
    }
    return defaultPreset(config);
}

export function ensurePresets(config) {
    let changed = false;
    if (!Array.isArray(config.modelPresets) || !config.modelPresets.some((p) => p?.uid)) {
        config.modelPresets = presetsOf(config).map((p) => ({ ...p }));
        changed = true;
    }
    if (!config.modelPresets.some((p) => p.uid === config.defaultModelPreset)) {
        config.defaultModelPreset = config.modelPresets[0].uid;
        changed = true;
    }
    return changed;
}

function normalizePresetName(name) {
    return String(name ?? "")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, MAX_NAME);
}

function applyRetryCountPatch(preset, value) {
    if (value === null || value === "") delete preset.retryCount;
    else preset.retryCount = retryCountOf({ retryCount: value });
}

function applyContextTriggerPatch(preset, patch) {
    const tokens = Math.round(Number(patch.contextTriggerTokens));
    const percent = Math.round(Number(patch.contextTriggerPercent));
    if (Number.isFinite(tokens) && tokens > 0) {
        preset.contextTriggerTokens = tokens;
        delete preset.contextTriggerPercent;
    } else if (Number.isFinite(percent) && percent > 0) {
        preset.contextTriggerPercent = clampContextTriggerPercent(percent);
        delete preset.contextTriggerTokens;
    } else {
        delete preset.contextTriggerTokens;
        delete preset.contextTriggerPercent;
    }
}

function validatePresetPatch(patch, profiles) {
    if (patch.profile !== undefined && !profiles.includes(String(patch.profile || ""))) return { error: "unknown_profile" };
    if (patch.model !== undefined && String(patch.model || "").trim().length > MAX_MODEL) return { error: "model_too_long" };
    if (patch.autoModelCandidates !== undefined && !Array.isArray(patch.autoModelCandidates)) return { error: "invalid_auto_model_candidates" };
    return null;
}

export function applyPresetPatch(preset, patch, profiles) {
    const invalid = validatePresetPatch(patch, profiles);
    if (invalid) return invalid;

    if (patch.name !== undefined) {
        const name = normalizePresetName(patch.name);
        preset.name = name;
        if (name) preset.named = true;
        else delete preset.named;
    }
    if (patch.profile !== undefined) {
        const uid = String(patch.profile || "");
        if (uid !== preset.profile) {
            preset.profile = uid;
            if (patch.model === undefined) preset.model = "";
            delete preset.openRouterPin;
            delete preset.autoModelCandidates;
        }
    }
    if (patch.model !== undefined) {
        const model = String(patch.model || "").trim();
        if (model !== preset.model && patch.openRouterPin === undefined) delete preset.openRouterPin;
        preset.model = model;
    }
    if (patch.thinkingLevel !== undefined) preset.thinkingLevel = String(patch.thinkingLevel || "").slice(0, 16);
    if (patch.openRouterPin !== undefined) {
        const tag = String(patch.openRouterPin || "")
            .trim()
            .slice(0, MAX_PIN);
        if (tag) preset.openRouterPin = tag;
        else delete preset.openRouterPin;
    }
    if (patch.contextTriggerPercent !== undefined || patch.contextTriggerTokens !== undefined) {
        applyContextTriggerPatch(preset, patch);
    }
    if (patch.retryCount !== undefined) applyRetryCountPatch(preset, patch.retryCount);
    if (patch.autoModelCandidates !== undefined) {
        const list = [...new Set(patch.autoModelCandidates.map((id) => String(id).trim()).filter(Boolean))].slice(0, MAX_AUTO_MODEL_CANDIDATES);
        if (list.length) preset.autoModelCandidates = list;
        else delete preset.autoModelCandidates;
    }
    return null;
}

export function addPreset(config, preset) {
    ensurePresets(config);
    const created = { uid: crypto.randomUUID(), name: "", profile: "", model: "", thinkingLevel: "", ...preset };
    config.modelPresets.push(created);
    return created;
}

export function removePreset(config, uid) {
    ensurePresets(config);
    const idx = config.modelPresets.findIndex((p) => p.uid === uid);
    if (idx < 0) return { error: "not_found" };
    if (config.modelPresets.length <= 1) return { error: "last_preset" };
    config.modelPresets.splice(idx, 1);
    if (config.defaultModelPreset === uid) config.defaultModelPreset = config.modelPresets[Math.min(idx, config.modelPresets.length - 1)].uid;
    return {};
}

export function presetsUsingProfile(config, profileUid) {
    return presetsOf(config).filter((p) => p.profile === profileUid).length;
}
