import {
    RECOVERABLE_TURN_STATUSES,
    cloneStoredMessage,
    deliveredAttachmentsFromMessages,
    isStandalonePendingTurn,
    sanitizeTurnStats,
    userMessageIdsOf,
} from "./messages.js";
import { loadChatHistory, replaceChatHistory } from "./sessions.js";
import { writePreview } from "./preview.js";
import { sanitizeVerification } from "../verification.js";

export function appendPendingUserTurn(chatId, { id, text, attachments = [], at = null, replyTo = null } = {}) {
    const content = String(text || "").trim();
    if (!chatId || (!content && !attachments.length)) return false;

    const turns = loadChatHistory(chatId);
    if (id && turns.some((turn) => userMessageIdsOf(turn?.messages).includes(id))) return false;

    const now = at || new Date().toISOString();
    turns.push({
        at: now,
        status: "pending",
        messages: [
            {
                role: "user",
                ...(id ? { id } : {}),
                content,
                at: now,
                ...(attachments.length ? { attachments } : {}),
                ...(replyTo ? { replyTo } : {}),
            },
        ],
    });
    replaceChatHistory(chatId, turns);
    writePreview(chatId, turns);
    return true;
}

function trailingPendingStart(turns) {
    let start = turns.length;
    while (start > 0 && isStandalonePendingTurn(turns[start - 1])) start -= 1;
    return start;
}

function placeRunTurn(turns, record, { turnId, recovery }) {
    const owned = new Set(userMessageIdsOf(record.messages));
    let originIndex = -1;
    let originAt = null;
    for (let i = turns.length - 1; i >= 0; i -= 1) {
        if (!isStandalonePendingTurn(turns[i])) continue;
        const id = turns[i].messages[0].id;
        if (!id || !owned.has(id)) continue;
        originIndex = i;
        originAt = turns[i].at || null;
        turns.splice(i, 1);
    }

    let index = turnId ? turns.findIndex((turn) => turn?.id === turnId) : -1;
    if (index < 0 && recovery) {
        const candidate = trailingPendingStart(turns) - 1;
        if (candidate >= 0 && turns[candidate]?.status === "interrupted") index = candidate;
    }

    if (index >= 0) {
        record.at = turns[index].at || record.at;
        turns[index] = record;
        return;
    }
    if (originAt) record.at = originAt;
    turns.splice(originIndex >= 0 ? originIndex : trailingPendingStart(turns), 0, record);
}

export function checkpointChatTurn(chatId, turnMessages, { turnId = null, baseMessages = null } = {}) {
    if (!chatId || !turnMessages?.length) return;

    const turns = loadChatHistory(chatId);
    const recovery = Array.isArray(baseMessages);
    const messages = recovery
        ? [...baseMessages.map(cloneStoredMessage), ...turnMessages.map(cloneStoredMessage)]
        : turnMessages.map(cloneStoredMessage);
    const now = new Date().toISOString();
    placeRunTurn(turns, { ...(turnId ? { id: turnId } : {}), at: now, status: "in_progress", checkpointAt: now, messages }, { turnId, recovery });
    replaceChatHistory(chatId, turns);
    writePreview(chatId, turns);
}

export function markChatTurnInterrupted(chatId) {
    if (!chatId) return false;
    const turns = loadChatHistory(chatId);
    let start = turns.length;
    while (start > 0 && RECOVERABLE_TURN_STATUSES.has(turns[start - 1]?.status)) start -= 1;
    if (start === turns.length) return false;
    const interruptedAt = new Date().toISOString();
    for (let i = start; i < turns.length; i += 1) {
        turns[i].status = "interrupted";
        turns[i].interruptedAt = interruptedAt;
    }
    replaceChatHistory(chatId, turns);
    return true;
}

export function settlePendingUserTurns(chatId) {
    if (!chatId) return false;
    const turns = loadChatHistory(chatId);
    let changed = false;
    for (const turn of turns) {
        if (!isStandalonePendingTurn(turn)) continue;
        delete turn.status;
        changed = true;
    }
    if (changed) replaceChatHistory(chatId, turns);
    return changed;
}

export function hasRecoverableChatTurn(chatId) {
    const turns = loadChatHistory(chatId);
    return RECOVERABLE_TURN_STATUSES.has(turns.at(-1)?.status);
}

export function prepareChatTurnRecovery(chatId) {
    if (!chatId) return false;
    const turns = loadChatHistory(chatId);
    let start = turns.length;
    while (start > 0 && RECOVERABLE_TURN_STATUSES.has(turns[start - 1]?.status)) start -= 1;
    if (start === turns.length) return false;

    const recoverable = turns.slice(start);
    const messages = recoverable.flatMap((turn) => (turn.messages || []).map(cloneStoredMessage));
    const completedToolCalls = new Set(messages.filter((message) => message?.role === "tool").map((message) => message.tool_call_id));
    const repairedMessages = [];
    for (const message of messages) {
        repairedMessages.push(message);
        if (message?.role !== "assistant" || !Array.isArray(message.tool_calls)) continue;
        for (const toolCall of message.tool_calls) {
            if (!toolCall?.id || completedToolCalls.has(toolCall.id)) continue;
            repairedMessages.push({
                role: "tool",
                tool_call_id: toolCall.id,
                content: "No durable result was recorded for this tool call. Inspect the current state before retrying it if needed.",
            });
        }
    }

    turns.splice(start, recoverable.length, {
        at: recoverable[0]?.at || new Date().toISOString(),
        status: "interrupted",
        interruptedAt: new Date().toISOString(),
        messages: repairedMessages,
    });
    replaceChatHistory(chatId, turns);
    writePreview(chatId, turns);
    return true;
}

export function lastChatTurnMessages(chatId) {
    const last = loadChatHistory(chatId).at(-1);
    return last?.messages?.map(cloneStoredMessage) || [];
}

export function findPendingUserTurn(chatId, id) {
    for (const turn of loadChatHistory(chatId)) {
        if (!isStandalonePendingTurn(turn)) continue;
        const message = turn.messages[0];
        if (message?.id === id) return message;
    }
    return null;
}

export function updatePendingUserTurn(chatId, id, { text }) {
    const turns = loadChatHistory(chatId);
    const turn = turns.find((row) => isStandalonePendingTurn(row) && row.messages[0]?.id === id);
    if (!turn) return { error: "not_found" };
    const message = turn.messages[0];
    const next = String(text ?? "").trim();
    if (!next && !message.attachments?.length) return { error: "empty_message" };
    message.content = next;
    replaceChatHistory(chatId, turns);
    writePreview(chatId, turns);
    return { message };
}

export function removePendingUserTurn(chatId, id) {
    const turns = loadChatHistory(chatId);
    const idx = turns.findIndex((row) => isStandalonePendingTurn(row) && row.messages[0]?.id === id);
    if (idx < 0) return false;
    turns.splice(idx, 1);
    replaceChatHistory(chatId, turns);
    writePreview(chatId, turns);
    return true;
}

export function isUserMessageInRunTurn(chatId, id) {
    return loadChatHistory(chatId).some((turn) => !isStandalonePendingTurn(turn) && userMessageIdsOf(turn.messages).includes(id));
}

export function appendChatTurn(chatId, turnMessages, extra = {}) {
    if (!chatId || !turnMessages?.length) return;

    const turns = loadChatHistory(chatId);
    const stats = sanitizeTurnStats(extra.stats);
    const verification = sanitizeVerification(extra.verification);
    const recovery = Array.isArray(extra.baseMessages);
    const storedMessages = turnMessages.map(cloneStoredMessage);
    const messages = recovery ? [...extra.baseMessages.map(cloneStoredMessage), ...storedMessages] : storedMessages;
    const attachments = extra.deliveredAttachments?.length ? extra.deliveredAttachments : deliveredAttachmentsFromMessages(messages);
    placeRunTurn(
        turns,
        {
            ...(extra.turnId ? { id: extra.turnId } : {}),
            at: new Date().toISOString(),
            messages,
            ...(stats ? { stats } : {}),
            ...(verification ? { verification } : {}),
            ...(attachments.length ? { attachments } : {}),
        },
        { turnId: extra.turnId || null, recovery },
    );

    replaceChatHistory(chatId, turns);
    writePreview(chatId, turns);
}
