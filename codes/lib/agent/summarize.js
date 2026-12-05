import {
    buildInitialMessages,
    countMessagesTokens,
    countRequestTokens,
    countTokens,
    getCompressTriggerTokens,
    getContextLimit,
    getKeepRecentTokenBudget,
} from "./context.js";
import {
    compressedSummaryTurn,
    hasRecoverableChatTurn,
    loadChatHistory,
    replaceChatHistoryAfterCompression,
    turnToMessages,
} from "./chat-history.js";
import { listAgents, getAgentByUuid } from "../agents-store.js";
import { listMemberSessionKeys, sessionOwnerUuid } from "../groups-store.js";
import { isAgentSessionRunning } from "./session.js";
import { getAllToolDefinitions } from "./tool-registry.js";
import { createLlmClient } from "../llm/client.js";
import { tokenScale } from "../llm/token-estimate.js";

const IDLE_COMPRESS_TRIGGER_TOKENS = 100_000;

const COMPRESS_SYSTEM = `You compress chat transcripts for long-term context storage.

Output a single markdown block with EXACTLY these sections (omit a section only if empty):
## Goal
The user's goal in this conversation.

## Constraints & Preferences
User preferences, coding style, constraints, and important decisions.

## Progress
### Done
### In Progress
### Blocked

## Key Decisions
Important technical decisions and rationale.

## Relevant Files
Files read, modified, or created (with paths).

## Critical Context
Critical values, error messages, configurations, command outputs that must survive compression.

Rules:
- Preserve facts, numbers, command outputs, decisions, errors, filenames, and what the user wanted.
- Same language as the source (Korean stays Korean, etc.).
- Dense markdown bullets or short paragraphs. No filler, no "summary:" prefix, no preamble.
- Do NOT invent information that is not in the transcript. If you are unsure, omit it.
- Earlier compressed summary (if provided above a --- separator) is already trusted context. Preserve its facts and refine/extend them, never drop them.`;

const TOOL_OUTPUT_TRIM_THRESHOLD = 600;
const TOOL_OUTPUT_KEEP_HEAD = 200;
const TOOL_OUTPUT_KEEP_TAIL = 200;

function contentToText(content) {
    if (typeof content === "string") return content;
    if (Array.isArray(content)) {
        return content
            .map((part) => {
                if (part?.type === "text") return part.text || "";
                if (part?.type === "image_url") return "[image]";
                return `[${part?.type || "part"}]`;
            })
            .join(" ");
    }
    return content == null ? "" : String(content);
}

function trimToolOutput(text) {
    if (typeof text !== "string" || text.length <= TOOL_OUTPUT_TRIM_THRESHOLD) return text;
    const head = text.slice(0, TOOL_OUTPUT_KEEP_HEAD);
    const tail = text.slice(-TOOL_OUTPUT_KEEP_TAIL);
    const omitted = text.length - head.length - tail.length;
    return `${head}\n…[trimmed ${omitted} chars]…\n${tail}`;
}

function messageToTranscriptLine(message) {
    if (message.role === "system") return `System: ${contentToText(message.content)}`;
    if (message.role === "user") return `User: ${contentToText(message.content)}`;
    if (message.role === "assistant") {
        const parts = [`Assistant: ${contentToText(message.content)}`];
        if (message.tool_calls?.length) {
            parts.push(`Tool calls: ${JSON.stringify(message.tool_calls)}`);
        }
        return parts.join("\n");
    }
    if (message.role === "tool") {
        return `Tool (${message.tool_call_id}): ${trimToolOutput(contentToText(message.content))}`;
    }
    return "";
}

function turnToTranscript(turn) {
    return turnToMessages(turn).map(messageToTranscriptLine).filter(Boolean).join("\n\n");
}

function itemTokens(item) {
    if (item.kind === "user") return countTokens(item.text);
    return countMessagesTokens(turnToMessages(item.turn));
}

function splitHistoryForCompression(turns, userMessage, recentBudget) {
    const items = turns.map((turn) => ({ kind: "turn", turn }));
    if (userMessage != null) items.push({ kind: "user", text: userMessage });

    const recentItems = [];
    let used = 0;
    let splitAt = 0;

    for (let i = items.length - 1; i >= 0; i--) {
        const tok = itemTokens(items[i]);
        if (used + tok > recentBudget && recentItems.length > 0) {
            splitAt = i + 1;
            break;
        }
        used += tok;
        recentItems.unshift(items[i]);
        if (i === 0) splitAt = 0;
    }

    return {
        oldItems: items.slice(0, splitAt),
        recentItems,
    };
}

function oldItemsToTranscript(oldItems) {
    const lines = [];
    let summaryPrefix = "";
    for (const item of oldItems) {
        if (item.kind === "user") {
            lines.push(`User: ${item.text}`);
        } else {
            const msgs = turnToMessages(item.turn);
            const summaryMsg = msgs.find((m) => m?.role === "system" && typeof m?.content === "string" && m.content.includes("compressed summary"));
            if (summaryMsg) {
                summaryPrefix = summaryPrefix ? `${summaryPrefix}\n\n${summaryMsg.content}` : summaryMsg.content;
                const remaining = msgs.filter((m) => m !== summaryMsg);
                if (remaining.length) lines.push(remaining.map(messageToTranscriptLine).filter(Boolean).join("\n\n"));
            } else {
                lines.push(turnToTranscript(item.turn));
            }
        }
    }
    const transcript = lines.join("\n\n");
    if (!summaryPrefix) return transcript;
    return `## Earlier conversation (compressed summary)\n\n${summaryPrefix}\n\n---\n\n${transcript}`;
}

function recentItemsToHistory(recentItems) {
    const history = [];
    for (const item of recentItems) {
        if (item.kind !== "turn") continue;
        const messages = item.turn?.messages;
        if (!Array.isArray(messages) || !messages.some((m) => m?.stateUpdate)) {
            history.push(item.turn);
            continue;
        }
        history.push({
            ...item.turn,
            messages: messages.map((m) => {
                if (!m?.stateUpdate) return m;
                const { stateUpdate: _dropped, ...rest } = m;
                return rest;
            }),
        });
    }
    return history;
}

function recentUserMessage(recentItems, fallback) {
    const last = recentItems[recentItems.length - 1];
    if (last?.kind === "user") return last.text;
    return fallback;
}

async function compressTranscript(llm, transcript, { signal } = {}) {
    const response = await llm.complete({
        messages: [
            { role: "system", content: COMPRESS_SYSTEM },
            {
                role: "user",
                content: `Compress this transcript into the structured summary. If a prior compressed summary appears above a "---" separator, treat it as trusted context and refine/extend it rather than dropping its facts:\n\n${transcript}`,
            },
        ],
        tool_choice: "none",
        signal,
    });
    const text = response.choices?.[0]?.message?.content?.trim();
    if (!text) throw new Error("Compression model returned empty summary");
    return text;
}

function repairToolPairIntegrity(messages) {
    const survivingCallIds = new Set();
    for (const m of messages) {
        if (m.role === "assistant" && Array.isArray(m.tool_calls)) {
            for (const tc of m.tool_calls) {
                if (tc?.id) survivingCallIds.add(tc.id);
            }
        }
    }

    const resultIds = new Set();
    for (const m of messages) {
        if (m.role === "tool" && m.tool_call_id) resultIds.add(m.tool_call_id);
    }

    const repaired = messages.filter((m) => !(m.role === "tool" && m.tool_call_id && !survivingCallIds.has(m.tool_call_id)));

    const patched = [];
    for (const m of repaired) {
        patched.push(m);
        if (m.role === "assistant" && Array.isArray(m.tool_calls)) {
            for (const tc of m.tool_calls) {
                if (tc?.id && !resultIds.has(tc.id)) {
                    patched.push({
                        role: "tool",
                        tool_call_id: tc.id,
                        content: "[Result from earlier conversation. See the context summary above]",
                    });
                    resultIds.add(tc.id);
                }
            }
        }
    }

    return patched;
}

async function applyIntelligentCompression(
    llm,
    userMessage,
    fullHistory,
    modelMeta,
    attachments = [],
    { signal, runtimeInfo = {}, chatId = null, archiveReason = "context_compression", excludeMessageIds = [] } = {},
) {
    const recentBudget = getKeepRecentTokenBudget(modelMeta, llm.provider);
    const { oldItems, recentItems } = splitHistoryForCompression(fullHistory, userMessage, recentBudget / tokenScale(modelMeta?.model));

    if (!oldItems.length) {
        return null;
    }

    const transcript = oldItemsToTranscript(oldItems);

    console.log(`tabyBot: compressing context (${oldItems.length} older block(s), keeping ~${recentBudget} recent tokens verbatim)`);

    const summary = await compressTranscript(llm, transcript, { signal });
    const recentHistory = recentItemsToHistory(recentItems);
    const latestUser = recentUserMessage(recentItems, userMessage);

    if (chatId) {
        replaceChatHistoryAfterCompression(chatId, recentHistory, summary, { reason: archiveReason });
    }

    const historyWithSummary = summary?.trim() ? [compressedSummaryTurn(summary), ...recentHistory] : recentHistory;
    const rebuilt = buildInitialMessages(latestUser, {
        history: historyWithSummary,
        modelMeta,
        attachments,
        runtimeInfo,
        excludeMessageIds,
        promptStateChatId: chatId,
    });
    return repairToolPairIntegrity(rebuilt);
}

export async function ensureWithinContextLimit(
    llm,
    userMessage,
    modelMeta,
    { chatId, onStatusPhase, attachments = [], session = null, runtimeInfo = {}, history = null, excludeMessageIds = [], toolTokens = 0 } = {},
) {
    const fullHistory = history ?? (chatId ? loadChatHistory(chatId) : []);
    const tokenCount = (messages) => countRequestTokens(messages, { model: modelMeta?.model, toolTokens });
    const trigger = getCompressTriggerTokens(modelMeta, llm?.provider);
    const hardLimit = getContextLimit(modelMeta);

    const buildOpts = { attachments, modelMeta, runtimeInfo, excludeMessageIds, promptStateChatId: chatId };
    let messages = buildInitialMessages(userMessage, { history: fullHistory, ...buildOpts });
    let tokens = tokenCount(messages);

    if (tokens <= trigger) {
        return { messages, didCompress: false };
    }

    messages = buildInitialMessages(userMessage, {
        history: fullHistory,
        truncateMemory: true,
        maxMemoryChars: 60000,
        ...buildOpts,
    });
    tokens = tokenCount(messages);

    if (tokens <= trigger) {
        return { messages, didCompress: false };
    }

    let compressed = null;
    try {
        if (session?.isAborted?.()) {
            return { messages, didCompress: false };
        }
        onStatusPhase?.("compressing");
        compressed = await applyIntelligentCompression(llm, userMessage, fullHistory, modelMeta, attachments, {
            signal: session?.signal,
            runtimeInfo,
            chatId,
            excludeMessageIds,
        });
        if (compressed) {
            messages = compressed;
            tokens = tokenCount(messages);
        }
    } catch (err) {
        if (session?.isAborted?.() || err?.name === "AbortError") {
            throw err;
        }
        console.warn("tabyBot: intelligent compression failed:", err.message || err);
    }

    if (tokens <= hardLimit) {
        return { messages, didCompress: Boolean(compressed) };
    }

    return {
        messages: buildInitialMessages(userMessage, {
            history: [],
            truncateMemory: true,
            maxMemoryChars: 40000,
            ...buildOpts,
        }),
        didCompress: false,
    };
}

function sessionNeedsCompression(chatId) {
    if (isAgentSessionRunning(chatId) || hasRecoverableChatTurn(chatId)) return false;
    const turns = loadChatHistory(chatId);
    return turns.some((t) => (t?.messages || []).some((m) => m?.role !== "system"));
}

async function compressSessionHistory(llm, chatId) {
    if (!sessionNeedsCompression(chatId)) return false;
    const compressed = await applyIntelligentCompression(llm, null, loadChatHistory(chatId), llm.modelMeta, [], {
        chatId,
        archiveReason: "manual_compression",
    });
    return compressed !== null;
}

function agentOverrides(agent) {
    return { preset: agent?.modelPreset || "", model: agent?.model?.trim() || "", thinkingLevel: agent?.thinkingLevel || "" };
}

function agentFor(chatId) {
    return getAgentByUuid(sessionOwnerUuid(chatId));
}

export async function compressIdleSession(chatId) {
    if (!sessionNeedsCompression(chatId)) return false;
    const agent = agentFor(chatId);
    const llm = await createLlmClient(agentOverrides(agent));
    const history = loadChatHistory(chatId);
    const tools = await getAllToolDefinitions();
    const messages = buildInitialMessages(null, {
        history,
        modelMeta: llm.modelMeta,
        promptStateChatId: chatId,
        runtimeInfo: { model: llm.provider.model, sessionKey: chatId, channel: "web", agentId: agent?.id },
    });
    const tokens = countRequestTokens(messages, { model: llm.modelMeta?.model, toolTokens: countTokens(tools) });
    if (tokens <= IDLE_COMPRESS_TRIGGER_TOKENS) return false;
    console.log(`tabyBot: idle context compression for ${chatId} (${tokens} tokens)`);
    const compressed = await applyIntelligentCompression(llm, null, history, llm.modelMeta, [], {
        chatId,
        archiveReason: "idle_compression",
    });
    return compressed !== null;
}

export async function compressBotSessions(chatIds = null, onProgress = null) {
    const ids =
        Array.isArray(chatIds) && chatIds.length
            ? chatIds
            : [
                  ...listAgents()
                      .map((a) => a.uuid)
                      .filter(Boolean),
                  ...listMemberSessionKeys(),
              ];
    const result = { compressed: 0, skipped: 0, failed: 0 };
    const candidates = ids.filter(sessionNeedsCompression);
    result.skipped = ids.length - candidates.length;
    if (!candidates.length) return result;
    let done = 0;
    onProgress?.(done, candidates.length);
    const clients = new Map();
    const clientFor = async (chatId) => {
        const overrides = agentOverrides(agentFor(chatId));
        const key = JSON.stringify(overrides);
        if (!clients.has(key)) clients.set(key, await createLlmClient(overrides));
        return clients.get(key);
    };
    for (const chatId of candidates) {
        try {
            const llm = await clientFor(chatId);
            if (await compressSessionHistory(llm, chatId)) result.compressed += 1;
            else result.skipped += 1;
        } catch (err) {
            console.warn(`tabyBot: manual session compression failed for ${chatId}:`, err?.message || err);
            result.failed += 1;
        }
        done += 1;
        onProgress?.(done, candidates.length);
    }
    return result;
}
