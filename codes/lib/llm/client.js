import crypto from "node:crypto";
import { getMergedProvider, loadUserConfig } from "../config-loader.js";
import { chatCompletions, chatCompletionsPing, createOpenAIClient } from "./openai-compatible.js";
import { codexComplete, codexPing } from "./codex-client.js";
import { grokComplete, grokPing } from "./grok-client.js";
import { githubCopilotComplete } from "./github-copilot-client.js";
import { claudeAgentComplete, claudeAgentPing } from "./claude-agent-client.js";
import { withCacheKeepAlive } from "./cache-keepalive.js";
import { withUsageLog } from "./usage-log.js";
import { ensureModelMeta, rememberContextWindow } from "./model-meta.js";
import { getProviderThinkingMeta, normalizeThinkingLevel } from "../thinking-levels.js";
import { isOpenRouterAlias, recordOpenRouterAlias } from "./openrouter-aliases.js";

const OAUTH_PROVIDER_TYPES = new Set(["codex-oauth", "grok-oauth", "github-copilot-oauth"]);

export function agentProvider(userConfig, overrides = {}) {
    const provider = getMergedProvider(userConfig, overrides.preset || "");
    if (overrides.preset) return provider;
    return applyAgentOverrides(provider, overrides);
}

function applyAgentOverrides(provider, { model, thinkingLevel } = {}) {
    if (model) {
        provider.model = model;
        provider.modelOverride = true;
        provider.autoMode = false;
        provider.openRouterPins = {};
    }
    if (thinkingLevel) provider.thinkingLevel = thinkingLevel;
    return provider;
}

export async function createLlmClient(overrides = {}) {
    return withUsageLog(await buildLlmClient(overrides));
}

async function buildLlmClient(overrides) {
    const userConfig = loadUserConfig();
    const provider = agentProvider(userConfig, overrides);
    const thinkingLevel = normalizeThinkingLevel(provider.thinkingLevel, provider.id);
    const attempts = Math.max(1, Number(provider.retryCount ?? 4) + 1);

    if (!OAUTH_PROVIDER_TYPES.has(provider.type)) {
        if (!provider.apiKey && !provider.apiKeyOptional) throw new Error("provider.apiKey is not set in settings.json");
    }
    if (!provider.model) throw new Error("provider.model is not set in settings.json");

    if (provider.type === "codex-oauth") {
        const modelMeta = await ensureModelMeta(provider);
        const thinkingParam = () => getProviderThinkingMeta(provider.id).param || "reasoning_effort";
        return withCacheKeepAlive({
            provider,
            modelMeta,
            ping({ messages, tools, tool_choice, signal, cacheKey }) {
                return codexPing({
                    cacheKey,
                    model: provider.model,
                    messages,
                    tools,
                    tool_choice,
                    signal,
                    thinkingLevel,
                    thinkingParam: thinkingParam(),
                });
            },
            complete({ messages, tools, tool_choice, stream, onTextDelta, signal, cacheKey }) {
                return codexComplete({
                    cacheKey,
                    model: provider.model,
                    messages,
                    tools: tools?.length ? tools : undefined,
                    tool_choice,
                    stream,
                    onTextDelta,
                    signal,
                    thinkingLevel,
                    thinkingParam: thinkingParam(),
                    attempts,
                });
            },
        });
    }

    if (provider.type === "grok-oauth") {
        const modelMeta = await ensureModelMeta(provider);
        const thinkingParam = () => getProviderThinkingMeta(provider.id).param || "reasoning";
        return withCacheKeepAlive({
            provider,
            modelMeta,
            ping({ messages, tools, tool_choice, signal, cacheKey }) {
                return grokPing({
                    cacheKey,
                    model: provider.model,
                    messages,
                    tools,
                    tool_choice,
                    signal,
                    thinkingLevel,
                    thinkingParam: thinkingParam(),
                });
            },
            complete({ messages, tools, tool_choice, stream, onTextDelta, signal, cacheKey }) {
                return grokComplete({
                    cacheKey,
                    model: provider.model,
                    messages,
                    tools: tools?.length ? tools : undefined,
                    tool_choice,
                    stream,
                    onTextDelta,
                    signal,
                    thinkingLevel,
                    thinkingParam: thinkingParam(),
                    attempts,
                });
            },
        });
    }

    if (provider.type === "github-copilot-oauth") {
        const modelMeta = await ensureModelMeta(provider);
        return withCacheKeepAlive({
            provider,
            modelMeta,
            complete({ messages, tools, tool_choice, stream, onTextDelta, signal }) {
                return githubCopilotComplete({
                    model: provider.autoMode ? "auto" : provider.model,
                    messages,
                    tools: tools?.length ? tools : undefined,
                    tool_choice,
                    stream,
                    onTextDelta,
                    signal,
                    thinkingLevel,
                    thinkingParam: getProviderThinkingMeta(provider.id).param || "reasoning_effort",
                    autoModelCandidates: provider.autoModelCandidates,
                    attempts,
                });
            },
        });
    }

    if (provider.type === "claude-agent-sdk") {
        const modelMeta = await ensureModelMeta(provider);
        return withCacheKeepAlive({
            provider,
            modelMeta,
            ping({ messages, tools, signal, cacheKey }) {
                return claudeAgentPing({ cacheKey, model: provider.model, messages, tools, thinkingLevel, signal });
            },
            complete({ messages, tools, tool_choice, stream, onTextDelta, signal, cacheKey }) {
                return claudeAgentComplete({
                    cacheKey,
                    model: provider.model,
                    messages,
                    tools: tools?.length ? tools : undefined,
                    tool_choice,
                    stream,
                    onTextDelta,
                    signal,
                    thinkingLevel,
                    attempts,
                    onContextWindow: (contextWindow) => rememberContextWindow(modelMeta, contextWindow),
                });
            },
        });
    }

    if (provider.type !== "openai-compatible") {
        throw new Error(`Unsupported provider type: ${provider.type}`);
    }

    const modelMeta = await ensureModelMeta(provider);
    const client = await createOpenAIClient({
        baseURL: provider.baseURL,
        apiKey: provider.apiKey,
        extraHeaders: provider.extraHeaders,
    });

    const thinkingParam = () => getProviderThinkingMeta(provider.id).param || "reasoning_effort";
    const pinnedProvider = provider.id === "openrouter" ? provider.openRouterPins?.[provider.model] || "" : "";
    const providerRouting = pinnedProvider ? { order: [pinnedProvider], allow_fallbacks: false } : null;
    const sessionHeaders = (cacheKey) =>
        provider.sessionHeader ? { [provider.sessionHeader]: cacheKey ? String(cacheKey) : crypto.randomUUID() } : undefined;
    return withCacheKeepAlive({
        provider,
        modelMeta,
        ping({ messages, tools, tool_choice, signal, cacheKey }) {
            return chatCompletionsPing({
                client,
                model: provider.model,
                messages,
                tools,
                tool_choice,
                signal,
                thinkingLevel,
                thinkingParam: thinkingParam(),
                providerRouting,
                headers: sessionHeaders(cacheKey),
            });
        },
        complete({ messages, tools, tool_choice, stream, onTextDelta, signal, cacheKey }) {
            const done = chatCompletions({
                client,
                model: provider.model,
                messages,
                tools: tools?.length ? tools : undefined,
                tool_choice,
                stream,
                onTextDelta,
                signal,
                thinkingLevel,
                thinkingParam: thinkingParam(),
                providerRouting,
                headers: sessionHeaders(cacheKey),
                attempts,
            });
            if (provider.id !== "openrouter" || !isOpenRouterAlias(provider.model)) return done;
            return done.then((result) => {
                recordOpenRouterAlias(provider.model, result?.model);
                return result;
            });
        },
    });
}
