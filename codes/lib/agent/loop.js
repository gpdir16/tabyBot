import { loadAgentConfig, loadUserConfig } from "../config-loader.js";
import { createLlmClient, agentProvider } from "../llm/client.js";
import { assistantMessageToPlain, stripReasoning } from "../llm/messages.js";
import { executeTool, getAllToolDefinitions, toolResultContent } from "./tool-registry.js";
import { buildToolResultContent } from "../llm/vision.js";
import { extractTurnMessages } from "./chat-history.js";
import { ensureWithinContextLimit } from "./summarize.js";
import { clearFileReadCache } from "../tools/file.js";
import { countMessagesTokens, countRequestTokens, countTokens } from "./context.js";
import { learnTokenScale } from "../llm/token-estimate.js";
import { firstAgentId, firstAgent, getAgent } from "../agents-store.js";
import { buildPendingUserMessages, deliveredAttachmentsFromMessages } from "./history/messages.js";
import { EMPTY_REPLY_HINT, PROGRESS_NUDGE_HINT, QUIET_EMPTY_HINT, SILENT_TO_USER_HINT } from "./session.js";
import { purgeOnceSecrets } from "./user-ask.js";
import { resolveVerificationMode, runVerification, sanitizeVerification, shouldVerifyTurn } from "./verification.js";

const SILENT_REPLY_TOKEN = "__SILENT__";
const TOOL_BUDGET_ERROR = { error: "Tool call budget exceeded for this turn." };
const USER_STEERED_RESULT = {
    ok: false,
    error: "Not run: the user sent a new message. Read it first, then run this again only if it is still needed.",
};
const EMPTY_STATS = { toolCallCount: 0, modelCallCount: 0, tokensUsed: 0, contextWindow: 128000 };
const NON_WORK_TOOLS = new Set(["user_say", "report_progress", "user_ask", "secret_request"]);

function parseToolArgs(raw) {
    try {
        return { ok: true, args: JSON.parse(raw || "{}") };
    } catch {
        return { ok: false };
    }
}

function providerKey(provider) {
    return [
        provider.presetUid || "",
        provider.profileUid || "",
        provider.id,
        provider.type,
        provider.baseURL,
        provider.model,
        provider.autoMode,
        provider.thinkingLevel || "",
        provider.openRouterPins?.[provider.model] || "",
        provider.retryCount ?? "",
        ...(provider.autoModelCandidates || []),
    ].join("\u0000");
}

function isSilentReply(content) {
    if (typeof content !== "string") return false;
    const t = content.trim();
    return t.startsWith(SILENT_REPLY_TOKEN) || t.endsWith(SILENT_REPLY_TOKEN);
}

function isStoppedError(err, session) {
    return Boolean(session?.isAborted?.() || err?.name === "AbortError");
}

function buildToolImageObservation(result, { visionEnabled = false } = {}) {
    if (!visionEnabled || !result || typeof result !== "object" || !result.__image) return null;
    const { __image, ...stripped } = result;
    return {
        role: "user",
        content: buildToolResultContent(JSON.stringify(stripped) ?? "", __image, { visionEnabled }),
        at: new Date().toISOString(),
    };
}

class AgentTurn {
    constructor({
        llm,
        messages,
        contextBaseLength,
        session,
        setStatus,
        onToolProgress,
        onTextDelta,
        onCheckpoint,
        onPendingDelivered,
        quietEmpty,
        silenceHint,
        maxEmptyReplyRetries,
        cacheKey,
        toolTokens,
        automated = false,
        verificationMode = "off",
    }) {
        this.llm = llm;
        this.cacheKey = cacheKey || null;
        this.verificationMode = verificationMode;
        this.verification = null;
        this.workToolCallCount = 0;
        this.spokenTexts = [];
        this.inputTokens = 0;
        this.cachedTokens = 0;
        this.messages = messages;
        this.contextBaseLength = contextBaseLength;
        this.session = session;
        this.setStatus = setStatus;
        this.onToolProgress = onToolProgress;
        this.automated = automated;
        this.progressNudged = false;
        this.onTextDelta = onTextDelta;
        this.onCheckpoint = onCheckpoint;
        this.onPendingDelivered = onPendingDelivered;
        this.quietEmpty = quietEmpty;
        this.silenceHint = silenceHint || SILENT_TO_USER_HINT;
        this.maxEmptyReplyRetries = maxEmptyReplyRetries;
        this.toolCallCount = 0;
        this.modelCallCount = 0;
        this.partialText = null;
        this.toolTokens = toolTokens || 0;
        this.usageAnchor = null;
        this.silenceRejected = false;
    }

    get stopRequested() {
        return Boolean(this.session?.isAborted?.());
    }

    stats() {
        const contextWindow = this.llm.modelMeta?.contextWindow ?? 128000;
        return {
            toolCallCount: this.toolCallCount,
            modelCallCount: this.modelCallCount,
            tokensUsed: this.contextTokens(),
            contextWindow,
        };
    }

    contextTokens() {
        const model = this.llm.modelMeta?.model || "";
        const anchor = this.usageAnchor;
        if (!anchor || anchor.model !== model) return countRequestTokens(this.messages, { model, toolTokens: this.toolTokens });
        return anchor.tokens + countRequestTokens(this.messages.slice(anchor.length), { model });
    }

    learnUsage(usage, sentLength, toolTokens) {
        const actual = Number(usage?.prompt_tokens ?? usage?.input_tokens) || 0;
        if (!actual) return;
        const model = this.llm.modelMeta?.model || "";
        learnTokenScale(model, countMessagesTokens(this.messages.slice(0, sentLength)) + toolTokens, actual);
        this.usageAnchor = { model, length: sentLength, tokens: actual };
    }

    rejectSilence() {
        if (this.quietEmpty || this.silenceRejected) return false;
        this.silenceRejected = true;
        this.messages.push({ role: "user", content: this.silenceHint });
        return true;
    }

    recordUsage(usage) {
        if (!usage) return;
        this.inputTokens += Number(usage.prompt_tokens ?? usage.input_tokens) || 0;
        this.cachedTokens += Number(usage.prompt_tokens_details?.cached_tokens ?? usage.input_tokens_details?.cached_tokens) || 0;
    }

    logCacheUsage() {
        if (!this.inputTokens) return;
        const pct = Math.round((this.cachedTokens / this.inputTokens) * 100);
        console.log(
            `tabyBot: prompt cache ${this.cacheKey || "-"} calls=${this.modelCallCount} input=${this.inputTokens} cached=${this.cachedTokens} (${pct}%)`,
        );
    }

    result(extra = {}) {
        this.logCacheUsage();
        const turnMessages = extractTurnMessages(this.messages, this.contextBaseLength);
        return {
            ...extra,
            stats: this.stats(),
            turnMessages,
            deliveredAttachments: deliveredAttachmentsFromMessages(turnMessages),
        };
    }

    stopped(partialText = this.partialText) {
        return this.result({ text: partialText?.trim() || null, error: "stopped_by_user" });
    }

    replyResult(reply) {
        return this.result({
            text: reply.silent ? null : reply.text,
            usage: reply.usage,
            silent: reply.silent || false,
            ...(this.verification ? { verification: this.verification } : {}),
        });
    }

    checkpoint() {
        this.onCheckpoint?.(extractTurnMessages(this.messages, this.contextBaseLength));
    }

    injectPendingUserMessages() {
        if (!this.session) return false;
        const pending = this.session.drainPendingMessages();
        if (!pending.length) return false;
        const messages = buildPendingUserMessages(pending);
        if (!messages.length) return false;
        this.messages.push(...messages);
        this.verification = null;
        this.spokenTexts = [];
        const ids = messages.map((message) => message.id).filter(Boolean);
        this.session.markDelivered?.(ids);
        if (ids.length) this.onPendingDelivered?.(ids);
        return true;
    }

    pushToolResult(toolCallId, result) {
        this.messages.push({ role: "tool", tool_call_id: toolCallId, content: toolResultContent(result) });
    }

    pushSkippedToolResults(toolCalls, startIndex = 0, result = { ok: false, aborted: true, error: "Stopped by user." }) {
        for (let i = startIndex; i < toolCalls.length; i += 1) this.pushToolResult(toolCalls[i].id, result);
    }

    streamDelta() {
        if (!this.onTextDelta) return undefined;
        return (delta, full) => {
            this.partialText = full;
            this.setStatus("streaming");
            this.onTextDelta(delta, full);
        };
    }

    async completeTextReply() {
        for (let attempt = 0; attempt < this.maxEmptyReplyRetries; attempt++) {
            if (this.stopRequested) return null;

            if (attempt > 0 && this.messages.at(-1)?.role !== "user") {
                this.messages.push({ role: "user", content: this.quietEmpty ? QUIET_EMPTY_HINT : EMPTY_REPLY_HINT });
            }

            this.setStatus("thinking");
            this.modelCallCount += 1;
            const sentLength = this.messages.length;
            let response;
            try {
                response = await this.llm.complete({
                    messages: this.messages,
                    tool_choice: "none",
                    stream: Boolean(this.onTextDelta),
                    onTextDelta: this.streamDelta(),
                    signal: this.session?.signal,
                    cacheKey: this.cacheKey,
                });
            } catch (err) {
                if (isStoppedError(err, this.session)) {
                    if (err.partialText) this.partialText = err.partialText;
                    return null;
                }
                throw err;
            }
            this.recordUsage(response.usage);
            this.learnUsage(response.usage, sentLength, 0);

            if (this.stopRequested) return null;

            const raw = response.choices?.[0]?.message;
            if (!raw) continue;

            const msg = assistantMessageToPlain(raw);
            if (msg.content?.trim()) {
                this.messages.push(msg);
                this.checkpoint();
                if (isSilentReply(msg.content)) {
                    if (this.rejectSilence()) continue;
                    return { text: null, usage: response.usage, silent: true };
                }
                return { text: msg.content, usage: response.usage };
            }
        }

        return null;
    }

    async verifyFinalAnswer(text) {
        if (!shouldVerifyTurn(this.verificationMode, { workToolCallCount: this.workToolCallCount, finalText: text })) {
            return { skipped: true };
        }
        if (this.stopRequested) return { stopped: true };

        this.setStatus("verifying");
        const verdict = await runVerification({
            llm: this.llm,
            messages: this.messages,
            finalText: text,
            currentIndex: this.contextBaseLength,
            language: loadUserConfig().language || "en",
            signal: this.session?.signal,
        });
        if (verdict.aborted) return { stopped: true };
        this.modelCallCount += 1;
        this.verification = sanitizeVerification({ status: verdict.status, issues: verdict.issues });
        return { done: true };
    }

    textToVerify(reply) {
        if (!reply.silent) return reply.text?.trim() || "";
        return this.spokenTexts.join("\n\n");
    }

    async finishVerifiedReply(reply) {
        const reviewText = this.textToVerify(reply);
        if (reviewText) {
            const check = await this.verifyFinalAnswer(reviewText);
            if (check.stopped) return this.stopped(this.partialText || (reply.silent ? null : reply.text));
        }
        return this.replyResult(reply);
    }

    async finishTextOnlyReply(choice, response) {
        if (choice.content?.trim()) {
            this.messages.push(choice);
            this.checkpoint();
            if (this.injectPendingUserMessages()) return undefined;
            if (isSilentReply(choice.content)) {
                if (this.rejectSilence()) return undefined;
                return await this.finishVerifiedReply({ text: null, usage: response.usage, silent: true });
            }
            return await this.finishVerifiedReply({ text: choice.content, usage: response.usage });
        }

        if (this.stopRequested) return this.stopped();

        const recovered = await this.completeTextReply();
        if (this.stopRequested) return this.stopped(this.partialText || recovered?.text);
        if (recovered) {
            if (this.injectPendingUserMessages()) return undefined;
            return await this.finishVerifiedReply(recovered);
        }

        return this.result({ text: null, error: "empty_reply_exhausted" });
    }

    async runToolCalls(toolCalls, ctx) {
        const { maxToolCalls, toolContext, visionSupport } = ctx;
        const imageObservations = [];

        for (let toolIndex = 0; toolIndex < toolCalls.length; toolIndex += 1) {
            const tc = toolCalls[toolIndex];
            if (this.toolCallCount >= maxToolCalls) {
                this.pushSkippedToolResults(toolCalls, toolIndex, TOOL_BUDGET_ERROR);
                this.checkpoint();
                break;
            }

            if (this.stopRequested) {
                this.pushSkippedToolResults(toolCalls, toolIndex);
                return this.stopped();
            }

            if (this.session?.hasPendingMessages?.()) {
                this.pushSkippedToolResults(toolCalls, toolIndex, USER_STEERED_RESULT);
                this.checkpoint();
                break;
            }

            this.setStatus("tools", tc.function.name);

            const parsed = parseToolArgs(tc.function.arguments);
            if (!parsed.ok) {
                this.pushToolResult(tc.id, {
                    ok: false,
                    error: `Tool arguments were not valid JSON for ${tc.function.name}; the call was not executed.`,
                });
                this.checkpoint();
                continue;
            }
            this.toolCallCount += 1;
            if (!NON_WORK_TOOLS.has(tc.function.name)) this.workToolCallCount += 1;
            if (tc.function.name === "user_say") {
                const said = String(parsed.args?.text ?? "").trim();
                if (said) this.spokenTexts.push(said);
            }

            const toolProgress = (phase) => this.onToolProgress?.({ toolCallId: tc.id, name: tc.function.name, phase, at: new Date().toISOString() });
            toolProgress("start");

            if (this.session) this.session.toolRunning = true;
            const result = await executeTool(tc.function.name, parsed.args, {
                ...toolContext,
                messages: this.messages,
                llm: this.llm,
                contextTokens: () => this.contextTokens(),
                toolCall: tc,
                onAskCreated: () => this.checkpoint(),
                model: this.llm.provider.model,
                modelMeta: this.llm.modelMeta,
                signal: this.session?.signal,
                onStatusPhase: this.setStatus,
            }).finally(() => {
                if (this.session) this.session.toolRunning = false;
            });

            this.pushToolResult(tc.id, result);
            toolProgress("end");
            if (
                !this.automated &&
                !this.progressNudged &&
                this.toolCallCount >= 3 &&
                !this.messages.some((m) => Array.isArray(m.tool_calls) && m.tool_calls.some((tc2) => tc2.function?.name === "report_progress"))
            ) {
                this.progressNudged = true;
                this.messages.push({ role: "user", content: PROGRESS_NUDGE_HINT, at: new Date().toISOString() });
            }
            if (this.stopRequested) {
                this.pushSkippedToolResults(toolCalls, toolIndex + 1);
                this.checkpoint();
                return this.stopped();
            }
            this.checkpoint();
            const imageObservation = buildToolImageObservation(result, { visionEnabled: visionSupport });
            if (imageObservation) imageObservations.push(imageObservation);
        }

        if (imageObservations.length) {
            this.messages.push(...imageObservations);
            this.checkpoint();
        }
        return undefined;
    }

    async callModel({ tools, toolChoice }) {
        this.setStatus("thinking");
        this.modelCallCount += 1;
        const sentLength = this.messages.length;
        try {
            const response = await this.llm.complete({
                messages: this.messages,
                tools,
                tool_choice: toolChoice,
                stream: Boolean(this.onTextDelta),
                onTextDelta: this.streamDelta(),
                signal: this.session?.signal,
                cacheKey: this.cacheKey,
            });
            this.recordUsage(response.usage);
            this.learnUsage(response.usage, sentLength, this.toolTokens);
            return { response };
        } catch (err) {
            if (isStoppedError(err, this.session)) {
                if (err.partialText) this.partialText = err.partialText;
                return { stopped: this.stopped() };
            }
            throw err;
        }
    }

    async finishAfterRounds(maxRounds) {
        if (this.stopRequested) return this.stopped();

        const recovered = await this.completeTextReply();
        if (this.stopRequested) return this.stopped(this.partialText || recovered?.text);
        if (recovered) {
            let latest = recovered;
            for (let extraRound = 0; extraRound < maxRounds; extraRound += 1) {
                if (!this.injectPendingUserMessages()) break;

                if (this.stopRequested) return this.stopped(this.partialText || latest.text);

                const extra = await this.completeTextReply();
                if (this.stopRequested) return this.stopped(this.partialText || extra?.text);
                if (!extra) break;
                latest = extra;
            }
            return await this.finishVerifiedReply(latest);
        }

        return this.result({ text: null, error: "tool_rounds_exceeded" });
    }
}

export async function runAgent(userMessage, options = {}) {
    try {
        return await runAgentTurn(userMessage, options);
    } catch (err) {
        if (isStoppedError(err, options.session)) {
            return {
                text: err.partialText?.trim() || null,
                error: "stopped_by_user",
                stats: EMPTY_STATS,
                turnMessages: [],
            };
        }
        console.error("Agent loop error:", err?.stack || err);
        return {
            text: null,
            error: "agent_error",
            errorDetail: err?.message || String(err),
            stats: EMPTY_STATS,
            turnMessages: [],
        };
    } finally {
        const sessionKey = options.sessionKey || options.chatId;
        if (sessionKey) {
            try {
                purgeOnceSecrets(sessionKey);
            } catch (err) {
                console.warn(`tabyBot: one-time secret cleanup failed: ${err?.message || err}`);
            }
        }
    }
}

function agentModelOverrides(agent) {
    return {
        preset: agent?.modelPreset || "",
        model: agent?.model?.trim() || "",
        thinkingLevel: agent?.thinkingLevel || "",
    };
}

async function syncTurnProvider(turn, overrides, activeProviderKey) {
    const configured = agentProvider(loadUserConfig(), overrides);
    if (providerKey(configured) === activeProviderKey) return activeProviderKey;
    turn.llm = await createLlmClient(overrides);
    for (const message of turn.messages) stripReasoning(message);
    return providerKey(turn.llm.provider);
}

async function runAgentTurn(
    userMessage,
    {
        chatId,
        sessionKey = null,
        agentId = null,
        onTextDelta,
        onStatusPhase,
        onToolProgress,
        attachments = [],
        session = null,
        history = null,
        persistHistory = true,
        consultDepth = 0,
        consultPath = null,
        colleague = null,
        onCheckpoint,
        onPendingDelivered,
        quietEmpty = false,
        silenceHint = null,
        todoId = null,
        userMessageMeta = null,
        automated = false,
    } = {},
) {
    clearFileReadCache();
    const resolvedSessionKey = sessionKey || chatId;
    const resolvedAgentId = agentId || firstAgentId();
    const agent = getAgent(resolvedAgentId) || firstAgent();
    const verificationMode = resolveVerificationMode(agent, loadUserConfig());
    const agentOverrides = agentModelOverrides(agent);
    const llm = await createLlmClient(agentOverrides);
    const agentConfig = loadAgentConfig();
    const setStatus = (phase, detail = null) => onStatusPhase?.(phase, detail);
    const maxRounds = agentConfig.maxToolRoundsPerTurn ?? agentConfig.maxToolRounds ?? 16;
    const maxToolCalls = agentConfig.maxToolCallsPerTurn ?? 20;
    const maxEmptyReplyRetries = agentConfig.maxEmptyReplyRetries ?? 8;

    setStatus("generating");
    const ownedMessageIds = [userMessageMeta?.id, ...(session?.pendingMessageIds?.() || [])].filter(Boolean);
    const tools = await getAllToolDefinitions({ consult: consultDepth > 0 });
    const toolTokens = countTokens(tools);
    const contextResult = await ensureWithinContextLimit(llm, userMessage, llm.modelMeta, {
        toolTokens,
        chatId: persistHistory === false ? null : resolvedSessionKey,
        onStatusPhase: setStatus,
        attachments,
        session,
        excludeMessageIds: ownedMessageIds,
        runtimeInfo: {
            model: llm.provider.model,
            sessionKey: resolvedSessionKey,
            channel: "web",
            agentId: resolvedAgentId,
        },
        history: persistHistory === false ? (history ?? []) : history,
    });
    const messages = contextResult.messages;
    const contextBaseLength = messages.length - 1;
    const current = messages[contextBaseLength];
    if (userMessageMeta?.id) current.id = userMessageMeta.id;
    if (userMessageMeta?.replyTo) current.replyTo = userMessageMeta.replyTo;
    current.at = (userMessageMeta?.id && userMessageMeta.at) || new Date().toISOString();

    const turn = new AgentTurn({
        llm,
        messages,
        contextBaseLength,
        session,
        setStatus,
        onToolProgress,
        onTextDelta,
        onCheckpoint,
        onPendingDelivered,
        quietEmpty,
        silenceHint,
        maxEmptyReplyRetries,
        cacheKey: resolvedSessionKey,
        toolTokens,
        automated,
        verificationMode,
    });

    if (turn.stopRequested) return turn.stopped(null);

    const toolContext = {
        chatId,
        sessionKey: resolvedSessionKey,
        agentId: resolvedAgentId,
        consultDepth,
        consultPath: consultPath || [resolvedAgentId],
        colleague,
        todoId,
        fileSnapshots: new Map(),
    };
    let activeProviderKey = providerKey(turn.llm.provider);
    let visionSupport = Boolean(turn.llm.modelMeta?.supportsVision);

    for (let round = 0; round < maxRounds; round++) {
        activeProviderKey = await syncTurnProvider(turn, agentOverrides, activeProviderKey);
        visionSupport = Boolean(turn.llm.modelMeta?.supportsVision);
        turn.injectPendingUserMessages();
        if (turn.stopRequested) return turn.stopped();

        const toolChoice = turn.toolCallCount < maxToolCalls ? "auto" : "none";

        const { response, stopped: stoppedResult } = await turn.callModel({ tools, toolChoice });
        if (stoppedResult) return stoppedResult;

        if (turn.stopRequested) return turn.stopped();

        const raw = response.choices?.[0]?.message;
        if (!raw) throw new Error("Empty LLM response");

        const choice = assistantMessageToPlain(raw);
        const toolCalls = choice.tool_calls;
        if (!toolCalls?.length) {
            const finished = await turn.finishTextOnlyReply(choice, response);
            if (finished) return finished;
            continue;
        }

        messages.push(choice);
        turn.checkpoint();

        if (turn.toolCallCount >= maxToolCalls) {
            turn.pushSkippedToolResults(toolCalls, 0, TOOL_BUDGET_ERROR);
            turn.checkpoint();
            continue;
        }

        const stopped = await turn.runToolCalls(toolCalls, { maxToolCalls, toolContext, visionSupport });
        if (stopped) return stopped;
    }

    return turn.finishAfterRounds(maxRounds);
}
