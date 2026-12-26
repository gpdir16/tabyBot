import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { writeFileAtomic } from "../atomic-file.js";
import { TEMP_DIR } from "../paths.js";
import { fetchCodexModels } from "./codex-client.js";
import { fetchGrokModels } from "./grok-client.js";
import { fetchGithubCopilotModels } from "./github-copilot-client.js";
import { fetchClaudeModels } from "./claude-agent-client.js";

const CACHE_TTL_MS = 60 * 60 * 1000;

function buildHeaders(provider) {
    const key = String(provider.apiKey || "").trim();
    return {
        ...(key ? { Authorization: `Bearer ${key}` } : {}),
        ...(provider.extraHeaders || {}),
    };
}

function shouldSkipModel(id) {
    return /embed|moderat|whisper|dall-e|dalle|tts|sora|transcrib|rerank|guard/i.test(id);
}

function isNonTextType(raw) {
    const type = String(raw?.type || "").toLowerCase();
    return Boolean(type) && !["language", "chat", "llm", "text"].includes(type);
}

function normalizeEntry(entry) {
    const raw = typeof entry === "string" ? { id: entry } : entry;
    if (isNonTextType(raw)) return null;
    const id = raw?.id || raw?.name || raw?.model;
    if (!id || shouldSkipModel(id)) return null;

    const contextWindow = raw.context_window || raw.context_length || raw.max_model_len || raw.top_provider?.context_length || null;

    const modalities = raw.architecture?.input_modalities;
    const modalityStr = raw.architecture?.modality || "";
    let supportsVision = Array.isArray(modalities) && modalities.includes("image") ? true : /image/i.test(modalityStr) ? true : null;

    if (supportsVision === null) {
        supportsVision = guessVisionFromModelId(id);
    }

    const label = (raw.name && raw.name !== id ? raw.name : id).trim();
    return { id, label, contextWindow, supportsVision };
}

export function normalizeModelsList(payload) {
    const list = Array.isArray(payload?.data)
        ? payload.data
        : Array.isArray(payload)
          ? payload
          : Array.isArray(payload?.models)
            ? payload.models
            : [];
    const out = [];
    const seen = new Set();

    for (const raw of list) {
        const entry = normalizeEntry(raw);
        if (!entry || seen.has(entry.id)) continue;
        seen.add(entry.id);
        out.push(entry);
    }

    out.sort((a, b) => a.label.localeCompare(b.label, "en"));
    return out;
}

function cachePath(provider) {
    const safeBase = crypto
        .createHash("sha256")
        .update(provider.modelsDev?.length ? `${provider.baseURL || ""}|${provider.modelsDev.join(",")}|cost` : provider.baseURL || "")
        .digest("base64url")
        .slice(0, 24);
    return path.join(TEMP_DIR, `models-cache-${provider.id}-${safeBase}.json`);
}

function errorMessageOf(res, payload) {
    const err = payload?.error;
    const msg = (typeof err === "string" ? err : err?.message) || payload?.message || payload?.detail;
    return msg ? `${msg} (HTTP ${res.status})` : `HTTP ${res.status}${res.statusText ? ` ${res.statusText}` : ""}`;
}

async function requestModels(baseURL, provider) {
    let parsed;
    try {
        parsed = new URL(baseURL);
    } catch {
        throw new Error("baseURL must be an http or https URL");
    }
    if (!/^https?:$/.test(parsed.protocol)) throw new Error("baseURL must use http or https");
    let res;
    try {
        res = await fetch(`${baseURL}/models`, { headers: buildHeaders(provider), signal: AbortSignal.timeout(15_000) });
    } catch (err) {
        throw new Error(`Cannot reach ${baseURL}/models (${err?.cause?.code || err?.name || err?.message || "network error"})`);
    }
    const payload = await res.json().catch(() => null);
    if (!res.ok) throw new Error(errorMessageOf(res, payload));
    const list = payload?.data ?? payload?.models ?? payload;
    if (!Array.isArray(list)) throw new Error(`Unexpected /models response from ${baseURL}`);
    return normalizeModelsList(payload);
}

const MODELS_DEV_URL = "https://models.dev/api.json";

async function fillFromModelsDev(models, providerKeys) {
    let catalogs;
    try {
        const res = await fetch(MODELS_DEV_URL, { signal: AbortSignal.timeout(30_000) });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const all = await res.json();
        catalogs = providerKeys.map((key) => all?.[key]?.models).filter((c) => c && typeof c === "object");
    } catch (err) {
        console.warn(`tabyBot: models.dev unavailable (${err?.message || err}), using model list as is`);
        return models;
    }
    if (!catalogs.length) return models;
    const filled = models.map((m) => {
        const info = catalogs.map((c) => c[m.id]).find(Boolean);
        if (!info) return m;
        const input = info.modalities?.input;
        const filledEntry = {
            ...m,
            label: String(info.name || m.label).trim(),
            contextWindow: info.limit?.context || m.contextWindow,
            supportsVision: Array.isArray(input) ? input.includes("image") : m.supportsVision,
        };
        const price = Number(info.cost?.input);
        const cacheRead = Number(info.cost?.cache_read);
        if (price > 0 && cacheRead >= 0 && info.cost?.cache_read != null) filledEntry.cacheReadRatio = cacheRead / price;
        return filledEntry;
    });
    const known = filled.map((m) => m.contextWindow).filter((n) => n > 0);
    if (known.length) {
        const smallest = Math.min(...known);
        for (const m of filled) m.contextWindow ||= smallest;
    }
    filled.sort((a, b) => a.label.localeCompare(b.label, "en"));
    return filled;
}

export async function fetchProviderModelsDetailed(provider, { useCache = true } = {}) {
    if (provider?.type === "codex-oauth") {
        return { models: await fetchCodexModels(), baseURL: provider.baseURL };
    }
    if (provider?.type === "grok-oauth") {
        return { models: await fetchGrokModels(), baseURL: provider.baseURL };
    }
    if (provider?.type === "github-copilot-oauth") {
        return { models: await fetchGithubCopilotModels(), baseURL: provider.baseURL };
    }
    if (provider?.type === "claude-agent-sdk") {
        return { models: await fetchClaudeModels(), baseURL: provider.baseURL };
    }
    const baseURL = String(provider?.baseURL || "")
        .trim()
        .replace(/\/+$/, "");
    if (!baseURL) {
        throw new Error("baseURL required to list models");
    }

    const filePath = cachePath(provider);
    if (useCache && fs.existsSync(filePath)) {
        try {
            const cached = JSON.parse(fs.readFileSync(filePath, "utf8"));
            if (cached.fetchedAt && Date.now() - cached.fetchedAt < CACHE_TTL_MS) {
                return { models: cached.models, baseURL };
            }
        } catch {
            // 캐시를 못 읽으면 새로 받는다
        }
    }

    let models;
    let usedURL = baseURL;
    try {
        models = await requestModels(baseURL, provider);
    } catch (err) {
        if (/\/v\d+$/.test(baseURL)) throw err;
        try {
            models = await requestModels(`${baseURL}/v1`, provider);
            usedURL = `${baseURL}/v1`;
        } catch {
            throw err;
        }
    }
    if (provider.modelsDev?.length) models = await fillFromModelsDev(models, provider.modelsDev);
    writeFileAtomic(filePath, `${JSON.stringify({ fetchedAt: Date.now(), models }, null, 2)}\n`);
    return { models, baseURL: usedURL };
}

export async function fetchOpenRouterProviders(provider, model) {
    const modelId = String(model || "").trim();
    if (!modelId) throw new Error("model required");
    const base = String(provider.baseURL || "https://openrouter.ai/api/v1").replace(/\/$/, "");
    const modelPath = modelId
        .split("/")
        .filter(Boolean)
        .map((part) => encodeURIComponent(part))
        .join("/");
    const url = `${base}/models/${modelPath}/endpoints`;
    const baseHeaders = { Accept: "application/json", ...(provider.extraHeaders || {}) };
    let res = await fetch(url, { headers: baseHeaders });
    if ((res.status === 401 || res.status === 403) && provider.apiKey?.trim()) {
        res = await fetch(url, { headers: { ...baseHeaders, ...buildHeaders(provider) } });
    }
    const payload = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(payload.error?.message || res.statusText || "Failed to fetch providers");
    const list = payload?.data?.endpoints || payload?.endpoints;
    if (!Array.isArray(list)) return [];
    const out = [];
    const seen = new Set();
    for (const endpoint of list) {
        const tag = String(endpoint?.tag || endpoint?.provider_name || "").trim();
        if (!tag || seen.has(tag)) continue;
        seen.add(tag);
        out.push({ tag, name: String(endpoint?.provider_name || endpoint?.name || tag) });
    }
    out.sort((a, b) => a.name.localeCompare(b.name, "en"));
    return out;
}

export function findModelContextWindow(models, modelId) {
    const found = models?.find((m) => m.id === modelId);
    return found?.contextWindow || null;
}

function guessVisionFromModelId(modelId) {
    const id = String(modelId || "").toLowerCase();
    if (!id || /embed|whisper|dall-e|dalle|tts|sora|moderat|rerank/i.test(id)) return false;
    return /gpt-4o|gpt-4\.1|gpt-4-turbo|gpt-5|claude-3|claude-4|claude-sonnet|claude-opus|claude-haiku|gemini|pixtral|llava|qwen.*vl|\/vl|vision|kimi|moonshot|internvl|glm-4v|grok-4/i.test(
        id,
    );
}

export function cachedCacheReadRatio(provider) {
    if (!provider?.modelsDev?.length || !provider.model) return null;
    try {
        const cached = JSON.parse(fs.readFileSync(cachePath(provider), "utf8"));
        const ratio = cached.models?.find((m) => m.id === provider.model)?.cacheReadRatio;
        return Number.isFinite(ratio) ? ratio : null;
    } catch {
        return null;
    }
}

export function findModelVisionSupport(models, modelId) {
    const found = models?.find((m) => m.id === modelId);
    if (found && typeof found.supportsVision === "boolean") return found.supportsVision;
    return guessVisionFromModelId(modelId);
}
