import crypto from "node:crypto";
import { stripReasoning } from "../../llm/messages.js";
import { EMPTY_REPLY_HINT, GROUP_SILENCE_HINTS, PROGRESS_NUDGE_HINT, QUIET_EMPTY_HINT, SILENT_TO_USER_HINT, STOP_BY_USER_HINT } from "../session.js";

export const RECOVERY_PROMPT =
    "Internal continuation instruction: continue the same task naturally from the current conversation state. Treat the existing messages and tool results as completed work, do not restart completed work, and inspect the current state before retrying an incomplete tool. Do not mention this continuation or any internal recovery to the user.";

const INTERNAL_USER_HINTS = new Set([
    "You have enough tool output. Stop calling tools. Reply to the user in plain text now using results you already have.",
    STOP_BY_USER_HINT,
    EMPTY_REPLY_HINT,
    QUIET_EMPTY_HINT,
    SILENT_TO_USER_HINT,
    RECOVERY_PROMPT,
    PROGRESS_NUDGE_HINT,
    ...Object.values(GROUP_SILENCE_HINTS),
]);

export const RECOVERABLE_TURN_STATUSES = new Set(["pending", "in_progress", "interrupted"]);

export function cloneStoredMessage(message) {
    return JSON.parse(JSON.stringify(message));
}

export function isInternalStoredMessage(message) {
    return message?.role === "user" && INTERNAL_USER_HINTS.has(message.content);
}

export function isInternalHintText(text) {
    return INTERNAL_USER_HINTS.has(text);
}

export function isSilentMarkedText(text) {
    const t = typeof text === "string" ? text.trim() : "";
    return t.startsWith("__SILENT__") || t.endsWith("__SILENT__");
}

export function sayTextsFromMessage(message) {
    const out = [];
    for (const tc of message?.tool_calls || []) {
        if (tc?.function?.name !== "user_say") continue;
        try {
            const text = String(JSON.parse(tc.function.arguments || "{}")?.text || "").trim();
            if (text) out.push(text);
        } catch {
            // 인자 JSON이 깨진 호출은 건너뛴다.
        }
    }
    return out;
}

export function turnToMessages(turn) {
    return Array.isArray(turn?.messages) ? turn.messages : [];
}

export function deliveredAttachmentsFromMessages(messages) {
    const seen = new Set();
    const attachments = [];
    for (const message of messages || []) {
        if (message?.role !== "tool" || typeof message.content !== "string") continue;
        if (!message.content.includes('"attachment"')) continue;
        try {
            const attachment = JSON.parse(message.content)?.attachment;
            if (!attachment?.id || seen.has(attachment.id)) continue;
            seen.add(attachment.id);
            attachments.push(attachment);
        } catch {
            // 도구 결과가 JSON이 아니면 첨부 메타데이터가 없는 결과로 처리한다.
        }
    }
    return attachments;
}

export function extractTurnMessages(messages, fromIndex) {
    return messages
        .slice(fromIndex)
        .filter((m) => !isInternalStoredMessage(m))
        .map((m) => {
            if (typeof m.at !== "string" || !m.at) m.at = new Date().toISOString();
            return stripReasoning(cloneStoredMessage(m));
        });
}

export function sanitizeTurnStats(stats) {
    if (!stats || typeof stats !== "object") return null;
    const toolCallCount = Number(stats.toolCallCount);
    const modelCallCount = Number(stats.modelCallCount);
    const tokensUsed = Number(stats.tokensUsed);
    const contextWindow = Number(stats.contextWindow);
    if (![toolCallCount, modelCallCount, tokensUsed, contextWindow].some((n) => Number.isFinite(n) && n > 0)) return null;
    return {
        toolCallCount: Number.isFinite(toolCallCount) ? toolCallCount : 0,
        modelCallCount: Number.isFinite(modelCallCount) ? modelCallCount : 0,
        tokensUsed: Number.isFinite(tokensUsed) ? tokensUsed : 0,
        contextWindow: Number.isFinite(contextWindow) ? contextWindow : 0,
    };
}

export const ATTACHED_FILES_MARK = "[User attached files]";

export const SCHEDULED_TURN_MARKER = "[tabybot-scheduled]";

export const PENDING_USER_PREFIX = "The user sent additional message(s) while you were working:";

export const MESSAGE_BREAK_RE = /<message_break\s*\/>/gi;

export function splitMessageBubbles(text) {
    return String(text ?? "")
        .split(MESSAGE_BREAK_RE)
        .map((part) => part.trim())
        .filter(Boolean);
}

export function stripMessageBreaks(text) {
    return String(text || "")
        .replace(MESSAGE_BREAK_RE, " ")
        .replace(/[ \t]+/g, " ")
        .replace(/ *\n */g, "\n")
        .trim();
}

export function stripAttachedFiles(content) {
    const s = String(content || "");
    const i = s.indexOf(ATTACHED_FILES_MARK);
    return i === -1 ? s : s.slice(0, i).trim();
}

export function isScheduledTurnText(text) {
    return typeof text === "string" && text.includes(SCHEDULED_TURN_MARKER);
}

export function newMessageId() {
    return crypto.randomUUID();
}

export function isStandalonePendingTurn(turn) {
    const messages = turn?.messages || [];
    return turn?.status === "pending" && messages.length === 1 && messages[0]?.role === "user";
}

export function buildPendingUserMessages(items) {
    return (items || [])
        .map((item) => ({
            role: "user",
            ...(item.id ? { id: item.id } : {}),
            content: String(item.text || "").trim(),
            ...(item.at ? { at: item.at } : {}),
            ...(item.attachments?.length ? { attachments: item.attachments } : {}),
            ...(item.replyTo ? { replyTo: item.replyTo } : {}),
        }))
        .filter((message) => message.content || message.attachments?.length);
}

export function userMessageIdsOf(messages) {
    const ids = [];
    for (const m of messages || []) {
        if (m?.role !== "user") continue;
        if (typeof m.id === "string" && m.id) ids.push(m.id);
        for (const item of Array.isArray(m.queued) ? m.queued : []) {
            if (typeof item?.id === "string" && item.id) ids.push(item.id);
        }
    }
    return ids;
}
