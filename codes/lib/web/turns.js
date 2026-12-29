import { runAgent } from "../agent/loop.js";
import {
    RECOVERY_PROMPT,
    appendChatTurn,
    appendPendingUserTurn,
    checkpointChatTurn,
    hasRecoverableChatTurn,
    isInternalStoredMessage,
    isSilentMarkedText,
    lastChatTurnMessages,
    markChatTurnInterrupted,
    newMessageId,
    prepareChatTurnRecovery,
    settlePendingUserTurns,
    userMessageIdsOf,
    findPendingUserTurn,
    updatePendingUserTurn,
    removePendingUserTurn,
    isUserMessageInRunTurn,
} from "../agent/chat-history.js";
import { deliveredAttachmentsFromMessages } from "../agent/history/messages.js";
import {
    beginAgentSession,
    endAgentSession,
    enqueueAgentMessage,
    requestAgentStop,
    findPendingAgentMessage,
    updatePendingAgentMessage,
    removePendingAgentMessage,
} from "../agent/session.js";
import { ASK_CANCEL_USER_MESSAGE, cancelPendingAsk } from "../agent/user-ask.js";
import { cancelQueuedAgentWork, scheduleWork } from "../agent-queue.js";
import { loadUserConfig } from "../config-loader.js";
import { setTodoHandlers } from "../todos/scheduler.js";
import { SCHEDULED_TURN_MARKER, isScheduledTurnText } from "../agent/history/messages.js";
import { formatAgentError, t } from "../i18n.js";
import { emit } from "./bus.js";
import { ensureConversation, hasConversation, listConversations, toDisplayTurns } from "./conversations.js";
import { maybeScheduleSessionReview } from "../dreaming/review.js";
import { markUserActivity } from "../user-activity.js";
import { setProactiveRunner, CHECKIN_PROMPT } from "../proactive.js";

function isStoppedByUser(result) {
    return result?.error === "stopped_by_user";
}

function isReplyFailure(result) {
    return (result?.error === "tool_rounds_exceeded" || result?.error === "empty_reply_exhausted") && !result.text?.trim();
}

function shouldRecover(result) {
    return isReplyFailure(result) || result?.error === "agent_error" || result?.error === "agent_turn_failed";
}

const cancelledPendingIds = new Map();
const CANCELLED_PENDING_TTL_MS = 10 * 60 * 1000;
const CANCELLED_PENDING_MAX = 500;

function markCancelledPending(messageId) {
    cancelledPendingIds.set(messageId, Date.now());
    if (cancelledPendingIds.size <= CANCELLED_PENDING_MAX) return;
    const cutoff = Date.now() - CANCELLED_PENDING_TTL_MS;
    for (const [id, at] of cancelledPendingIds) if (at < cutoff) cancelledPendingIds.delete(id);
}

function consumeCancelledPending(messageId) {
    if (!cancelledPendingIds.has(messageId)) return false;
    cancelledPendingIds.delete(messageId);
    return true;
}

function prepareTurnOrigin(sessionKey, messageId, userText, displayText) {
    if (consumeCancelledPending(messageId)) return { cancelled: true };
    const pending = findPendingUserTurn(sessionKey, messageId);
    if (!pending) return { userText, displayText, replyTo: null };
    return { userText: String(pending.content ?? "").trim(), displayText: null, replyTo: pending.replyTo || null };
}

function skipCancelledOrigin({ session, sessionKey, agentId }) {
    const leftover = session.drainPendingMessages();
    endAgentSession(sessionKey);
    if (leftover.length) startUserTurn({ sessionKey, agentId, messages: leftover });
}

export function isSilentReply(result) {
    return Boolean(result?.silent) && !result?.text?.trim();
}

const OBSERVATION_TOOLS = new Set(["file_read", "session_search", "todo_list", "skills_read", "bg_status", "bg_list"]);

function isUnremarkableAutoTurn(result) {
    for (const m of result?.turnMessages || []) {
        if (m?.role === "user") {
            if (Array.isArray(m.content)) return false; // 이미지 관측 등: 도구가 무언가 수행했다
            const text = typeof m.content === "string" ? m.content : "";
            if (text && !isScheduledTurnText(text) && !isInternalStoredMessage(m)) return false;
        }
        if (m?.role === "assistant") {
            for (const tc of m.tool_calls || []) {
                const name = tc?.function?.name || "";
                if (name && !OBSERVATION_TOOLS.has(name)) return false;
            }
            const text = typeof m.content === "string" ? m.content.trim() : "";
            if (text && !isSilentMarkedText(text) && !m.tool_calls?.length) return false;
        }
    }
    return true;
}

function storableTurnMessages(turnMessages, { messageId = null, displayText = null, attachments = [] } = {}) {
    const messages = turnMessages.map((message) => ({ ...message }));
    const userMessage = messageId ? messages.find((message) => message?.role === "user" && message.id === messageId) : null;
    if (!userMessage) return messages;
    if (displayText != null) {
        userMessage.content = displayText;
    } else if (Array.isArray(userMessage.content)) {
        userMessage.content = userMessage.content.find((part) => part?.type === "text")?.text || "";
    }
    if (attachments.length) userMessage.attachments = attachments;
    return messages;
}

function saveChatTurn(sessionKey, result, { turnId, messageId, displayText, attachments, baseMessages }) {
    if (!result?.turnMessages?.length) return [];
    try {
        const stored = storableTurnMessages(result.turnMessages, { messageId, displayText, attachments });
        const delivered = deliveredAttachmentsFromMessages(baseMessages ? [...baseMessages, ...stored] : stored);
        appendChatTurn(sessionKey, stored, {
            turnId,
            stats: result.stats,
            verification: result.verification,
            deliveredAttachments: delivered,
            baseMessages,
        });
        return delivered;
    } catch (err) {
        console.error("Chat history save failed:", err?.stack || err);
        return [];
    }
}

function persistCompletedTurn({
    sessionKey,
    agentId,
    result,
    turnId,
    messageId,
    attachments,
    displayText,
    resumed,
    recoveryBaseMessages,
    automated,
}) {
    if (!hasConversation(sessionKey)) return;
    const skipPersist = automated && isUnremarkableAutoTurn(result);
    if (!skipPersist) {
        const delivered = saveChatTurn(sessionKey, result, {
            turnId,
            messageId,
            displayText,
            attachments,
            baseMessages: resumed ? recoveryBaseMessages : null,
        });
        if (delivered.length) result.deliveredAttachments = delivered;
        if (result?.error && !isStoppedByUser(result) && !(automated && isReplyFailure(result))) markChatTurnInterrupted(sessionKey);
    }
    maybeScheduleSessionReview({ sessionKey, agentId, result, automated });
}

const DELTA_FLUSH_MS = 60;

const SILENT_MARKER = "__SILENT__";

function markerPrefixTail(text) {
    for (let n = Math.min(SILENT_MARKER.length, text.length); n > 0; n -= 1) {
        if (SILENT_MARKER.startsWith(text.slice(-n))) return n;
    }
    return 0;
}

function createDeltaStream({ sessionKey, automated }) {
    let full = "";
    let sent = 0;
    let timer = null;

    function send(offset, text) {
        emit({ type: "delta", conversationId: sessionKey, offset, text, automated: automated || undefined });
    }

    function flush() {
        clearTimeout(timer);
        timer = null;
        const trimmed = full.trimEnd();
        if (full.trim().startsWith(SILENT_MARKER)) return;
        if (trimmed.endsWith(SILENT_MARKER)) {
            if (sent > 0) send(0, "");
            sent = 0;
            return;
        }
        const ready = trimmed.length - markerPrefixTail(trimmed);
        if (ready <= sent) return;
        send(sent, full.slice(sent, ready));
        sent = ready;
    }

    return {
        push(delta, nextFull) {
            const next = String(nextFull || "");
            if (next.length !== full.length + String(delta || "").length) sent = 0;
            full = next;
            if (!timer) timer = setTimeout(flush, DELTA_FLUSH_MS);
        },
        flush,
        stop() {
            clearTimeout(timer);
            timer = null;
        },
    };
}

function displaySignature(messages) {
    return JSON.stringify(toDisplayTurns([{ messages }]));
}

export async function runTurn({
    sessionKey,
    agentId,
    userText,
    displayText = null,
    attachments = [],
    replyTo = null,
    messageId = null,
    messageAt = null,
    recovery = false,
    quietEmpty = false,
    silenceHint = null,
    automated = false,
    todoId = null,
    mirror = null,
    onLeftover = null,
}) {
    const lang = loadUserConfig().language || "en";
    const session = beginAgentSession(sessionKey, { automated });
    if (messageId) {
        const origin = prepareTurnOrigin(sessionKey, messageId, userText, displayText);
        if (origin.cancelled) {
            skipCancelledOrigin({ session, sessionKey, agentId });
            return { error: "stopped_by_user", text: null };
        }
        userText = origin.userText;
        displayText = origin.displayText;
        if (origin.replyTo) replyTo = origin.replyTo;
        session.markDelivered([messageId]);
        emit({ type: "pending_delivered", conversationId: sessionKey, ids: [messageId] });
    }
    const turnId = newMessageId();
    let recoveryBaseMessages = recovery ? lastChatTurnMessages(sessionKey) : null;
    let resumed = recovery;
    const startedAt = Date.now();
    let lastPhase = null;
    let lastDisplay = null;
    let outcome = "failed";
    const deltas = createDeltaStream({ sessionKey, automated });

    const status = (phase, detail = null) => {
        if (phase === lastPhase && !detail) return;
        lastPhase = phase;
        deltas.flush();
        emit({ type: "status", conversationId: sessionKey, phase, detail, automated: automated || undefined });
    };

    try {
        status("generating", recovery ? "resuming interrupted run" : null);
        const run = (message, appendToRecovery = false) =>
            runAgent(message, {
                chatId: sessionKey,
                sessionKey,
                agentId,
                session,
                quietEmpty,
                silenceHint,
                todoId,
                attachments: appendToRecovery ? [] : attachments,
                userMessageMeta: appendToRecovery || !messageId ? null : { id: messageId, at: messageAt, replyTo },
                onStatusPhase: (phase, detail) => status(phase, detail),
                onToolProgress: (event) => emit({ type: "tool_progress", conversationId: sessionKey, ...event, automated: automated || undefined }),
                automated: automated || false,
                onTextDelta: (text, full) => deltas.push(text, full),
                onPendingDelivered: (ids) => emit({ type: "pending_delivered", conversationId: sessionKey, ids }),
                onCheckpoint: automated
                    ? undefined // 자동 턴은 중간 체크포인트를 쓰지 않는다. 무의미 턴이면 통째로 저장을 건너뛴다.
                    : (turnMessages) => {
                          if (!hasConversation(sessionKey)) return;
                          const messages = storableTurnMessages(turnMessages, { messageId, displayText, attachments });
                          checkpointChatTurn(sessionKey, messages, {
                              turnId,
                              baseMessages: appendToRecovery ? recoveryBaseMessages : null,
                          });
                          mirror?.(messages, { final: false });
                          const display = displaySignature(messages);
                          if (display === lastDisplay) return;
                          lastDisplay = display;
                          emit({ type: "turns_changed", conversationId: sessionKey });
                      },
            });

        let result = await run(userText, recovery);
        if (!recovery && !quietEmpty && shouldRecover(result) && markChatTurnInterrupted(sessionKey) && prepareChatTurnRecovery(sessionKey)) {
            recoveryBaseMessages = lastChatTurnMessages(sessionKey);
            session.dropPendingMessages(new Set(userMessageIdsOf(recoveryBaseMessages)));
            resumed = true;
            status("generating", "resuming interrupted run");
            result = await run(RECOVERY_PROMPT, true);
        }
        deltas.stop();
        const stoppedByUser = isStoppedByUser(result);
        if (stoppedByUser) outcome = "stopped";
        else if (!result?.error || result.error === "silent") outcome = "done";

        persistCompletedTurn({
            sessionKey,
            agentId,
            result,
            turnId,
            messageId: resumed ? null : messageId,
            attachments: resumed ? [] : attachments,
            displayText: resumed ? null : displayText,
            resumed,
            recoveryBaseMessages,
            automated,
        });
        if (mirror && result?.turnMessages?.length) {
            mirror(storableTurnMessages(result.turnMessages, { messageId, displayText, attachments }), { final: true, result });
        }

        if (stoppedByUser) {
            emit({
                type: "turn_done",
                conversationId: sessionKey,
                text: result.text?.trim() || t("stopped_by_user", lang),
                stats: result.stats || null,
                attachments: result.deliveredAttachments || [],
                error: null,
                stopped: true,
            });
            return result;
        }

        if (result?.error && result.error !== "silent") {
            const detail = result.errorDetail ? formatAgentError(new Error(result.errorDetail), lang) : t(result.error, lang) || result.error;
            emit({
                type: "turn_done",
                conversationId: sessionKey,
                text: null,
                stats: result.stats || null,
                attachments: result.deliveredAttachments || [],
                error: { code: result.error, detail },
                automated: automated || undefined,
            });
            return result;
        }

        emit({
            type: "turn_done",
            conversationId: sessionKey,
            text: isSilentReply(result) ? null : result.text || "",
            stats: result.stats || null,
            attachments: result.deliveredAttachments || [],
            error: null,
            silent: isSilentReply(result),
            verification: result.verification || null,
            elapsedMs: Date.now() - startedAt,
        });
        return result;
    } catch (err) {
        console.error("Agent turn error:", err?.stack || err);
        emit({
            type: "turn_done",
            conversationId: sessionKey,
            text: null,
            stats: null,
            error: { code: "agent_turn_failed", detail: formatAgentError(err, lang) },
        });
        return { error: "agent_turn_failed", text: null };
    } finally {
        deltas.stop();
        const leftover = session.drainPendingMessages();
        endAgentSession(sessionKey);
        continueAfterTurn({ sessionKey, agentId, outcome, leftover, onLeftover });
    }
}

function continueAfterTurn({ sessionKey, agentId, outcome, leftover, onLeftover }) {
    if (outcome === "stopped") settleStoppedConversation(sessionKey);
    else if (outcome === "done" && leftover.length) {
        if (onLeftover) onLeftover(leftover);
        else startUserTurn({ sessionKey, agentId, messages: leftover });
    }
}

function settleStoppedConversation(sessionKey) {
    try {
        if (settlePendingUserTurns(sessionKey)) emit({ type: "turns_changed", conversationId: sessionKey });
    } catch (err) {
        console.error("Pending user turn settle failed:", err?.stack || err);
    }
}

function startUserTurn({ sessionKey, agentId, messages }) {
    const [first, ...rest] = messages;
    void scheduleWork(
        "user",
        () =>
            runTurn({
                sessionKey,
                agentId,
                userText: first.text,
                displayText: first.text,
                attachments: first.attachments || [],
                replyTo: first.replyTo || null,
                messageId: first.id,
                messageAt: first.at,
            }),
        { sessionKey, cancellable: true },
    ).catch((err) => {
        console.error("Agent error:", err?.stack || err);
        emit({
            type: "turn_done",
            conversationId: sessionKey,
            text: null,
            stats: null,
            error: { code: "agent_turn_failed", detail: formatAgentError(err, loadUserConfig().language || "en") },
        });
    });
    for (const message of rest) enqueueAgentMessage(sessionKey, message);
}

export function dispatchMessage({ sessionKey, agentId, id = null, userText, attachments = [], replyTo = null }) {
    markUserActivity();
    const message = {
        id: id || newMessageId(),
        text: String(userText || "").trim(),
        attachments,
        at: new Date().toISOString(),
        ...(replyTo ? { replyTo } : {}),
    };
    try {
        if (!appendPendingUserTurn(sessionKey, message)) return { id: message.id, duplicate: true };
    } catch (err) {
        console.error("Pending user turn save failed:", err?.stack || err);
    }
    if (enqueueAgentMessage(sessionKey, message)) {
        cancelPendingAsk(sessionKey, ASK_CANCEL_USER_MESSAGE);
        return { id: message.id, queued: true };
    }
    startUserTurn({ sessionKey, agentId, messages: [message] });
    return { id: message.id, queued: false };
}

export function recoverInterruptedTurns({ memberSessions = [] } = {}) {
    const threads = listConversations()
        .filter((conversation) => hasRecoverableChatTurn(conversation.id))
        .map((conversation) => ({ sessionKey: conversation.id, agentId: conversation.agentId }));
    const members = memberSessions.filter((m) => hasRecoverableChatTurn(m.sessionKey));
    const targets = [...threads, ...members];
    void (async () => {
        for (const conversation of targets) {
            const { sessionKey } = conversation;
            if (!prepareChatTurnRecovery(sessionKey)) continue;
            try {
                await scheduleWork(
                    "user",
                    () =>
                        runTurn({
                            sessionKey,
                            agentId: conversation.agentId,
                            mirror: conversation.mirror || null,
                            userText: RECOVERY_PROMPT,
                            recovery: true,
                        }),
                    { sessionKey, cancellable: true },
                );
            } catch (err) {
                console.error("Interrupted turn recovery failed:", err?.stack || err);
            }
        }
    })();
}

function pendingMessageState(sessionKey, messageId) {
    const session = findPendingAgentMessage(sessionKey, messageId);
    if (session.delivered || isUserMessageInRunTurn(sessionKey, messageId)) return { delivered: true };
    const stored = findPendingUserTurn(sessionKey, messageId);
    const message = session.message || stored;
    if (!message) return { notFound: true };
    return { message, inSession: Boolean(session.message), inStore: Boolean(stored) };
}

export function editPendingMessage({ sessionKey, messageId, text }) {
    const state = pendingMessageState(sessionKey, messageId);
    if (state.delivered) return { error: "already_delivered" };
    if (state.notFound) return { error: "not_found" };
    const next = String(text ?? "").trim();
    const attachments = (Array.isArray(state.message.attachments) ? state.message.attachments : []).map((att) => ({
        id: att.id,
        name: att.name,
        mime: att.mime,
        size: att.size,
        ...(att.url ? { url: att.url } : {}),
        ...(att.caption ? { caption: att.caption } : {}),
    }));
    if (!next && !attachments.length) return { error: "empty_message" };
    if (state.inSession) updatePendingAgentMessage(sessionKey, messageId, { text: next });
    if (state.inStore) {
        const stored = updatePendingUserTurn(sessionKey, messageId, { text: next });
        if (stored.error) return { error: stored.error };
    }
    emit({
        type: "pending_changed",
        conversationId: sessionKey,
        action: "edit",
        id: messageId,
        message: {
            id: messageId,
            text: next,
            attachments,
            at: state.message.at || null,
            ...(state.message.replyTo ? { replyTo: state.message.replyTo } : {}),
        },
    });
    emit({ type: "conversations_changed" });
    return { ok: true, id: messageId };
}

export function cancelPendingMessage({ sessionKey, messageId }) {
    const state = pendingMessageState(sessionKey, messageId);
    if (state.delivered) return { error: "already_delivered" };
    if (state.notFound) return { error: "not_found" };
    if (state.inSession) removePendingAgentMessage(sessionKey, messageId);
    else markCancelledPending(messageId);
    if (state.inStore) removePendingUserTurn(sessionKey, messageId);
    emit({ type: "pending_changed", conversationId: sessionKey, action: "cancel", id: messageId });
    emit({ type: "conversations_changed" });
    return { ok: true, id: messageId };
}

export function stopConversation(sessionKey) {
    const stoppedQueued = cancelQueuedAgentWork(sessionKey);
    const stoppedActive = requestAgentStop(sessionKey);
    if (stoppedQueued && !stoppedActive) settleStoppedConversation(sessionKey);
    if (stoppedQueued || stoppedActive) {
        emit({
            type: "turn_done",
            conversationId: sessionKey,
            text: null,
            stats: null,
            error: null,
            stopped: true,
        });
    }
    return stoppedActive || stoppedQueued;
}

function buildFirePrompt(item) {
    const when = item.when ? ` (${item.when})` : "";
    const body = String(item.prompt || "").trim() || `Do the task: ${item.title}`;
    const isJob = (item.list || "user") !== "user";
    const editNote =
        item.lastEdit?.by === "user"
            ? `\nNote: the user last edited this task at ${item.lastEdit.at}${item.lastEdit.fields?.length ? ` (changed: ${item.lastEdit.fields.join(", ")})` : ""}. The text below is the current version.`
            : "";
    return `${SCHEDULED_TURN_MARKER}
${isJob ? `Scheduled job` : `Agent todo`} "${item.title}"${when}. This is an automatic run${isJob ? "" : " of a subcontracted task"}, not a user message.${editNote}

Task:
${body}

Follow the task for when to speak. If it does not say to report empty results, stay silent unless there is a real finding or a failure the user must know. Do not narrate negative checks (no "I looked", "nothing new", "the list is empty"), and do not post progress updates mid-run ("checking the page", "it loaded, extracting now"). Like a coworker, report only the finished job. Text written next to tool calls never reaches the user. If something cannot wait, send it with the user_say tool. If there is nothing to tell the user, reply with ONLY __SILENT__ as the entire message.`;
}

export function setProactiveHandler() {
    setProactiveRunner(async (agent) => {
        const sessionKey = agent.uuid;
        try {
            ensureConversation(sessionKey);
            const result = await runTurn({
                sessionKey,
                agentId: agent.id,
                userText: `${SCHEDULED_TURN_MARKER}\nAutomatic proactive check-in, not a user message.\n\n${CHECKIN_PROMPT}`,
                quietEmpty: true,
                automated: true,
            });
            if (!result || isSilentReply(result) || result.error) return result;
            const body = result.text?.trim();
            if (body) {
                emit({ type: "notice", level: "info", text: body.slice(0, 400), conversationId: sessionKey });
                emit({ type: "conversations_changed" });
            }
            return result;
        } catch (err) {
            console.error(`tabyBot: proactive check-in error (${agent.id}):`, err?.stack || err);
            return { error: "agent_turn_failed", text: null };
        }
    });
}

export function setTodoJobHandler() {
    setTodoHandlers({
        emit,
        async runAgent({ agent, item, sessionKey }) {
            const lang = loadUserConfig().language || "en";
            ensureConversation(sessionKey);
            try {
                const result = await runTurn({
                    sessionKey,
                    agentId: agent.id,
                    userText: buildFirePrompt(item),
                    quietEmpty: true,
                    automated: true,
                    todoId: item.id,
                });
                emit({ type: "todos_changed" });
                if (!result || isSilentReply(result)) return result;
                if (result.error) {
                    if (!isStoppedByUser(result)) {
                        emit({
                            type: "notice",
                            level: "error",
                            text: `${item.title}: ${result.errorDetail || result.error}`,
                            conversationId: sessionKey,
                        });
                    }
                    return result;
                }
                const body = result.text?.trim() || t("schedule_no_output", lang);
                emit({
                    type: "notice",
                    level: "info",
                    text: `${item.title}: ${body.slice(0, 400)}`,
                    conversationId: sessionKey,
                });
                emit({ type: "conversations_changed" });
                return result;
            } catch (err) {
                console.error("Todo job error:", err?.stack || err);
                emit({
                    type: "notice",
                    level: "error",
                    text: `${item.title}: ${err?.message || String(err)}`,
                    conversationId: sessionKey,
                });
                return { error: err?.message || String(err), silent: true };
            }
        },
        remindUser({ item }) {
            emit({
                type: "todo_due",
                title: item.title,
                kind: item.kind || "none",
                cron: item.cron || "",
                every: item.every || "",
                at: item.at || "",
                timezone: item.timezone || "",
                text: item.title,
                url: `/t/${item.id}`,
            });
            emit({ type: "todos_changed" });
        },
    });
}
