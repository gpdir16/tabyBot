import { scheduleWork } from "../agent-queue.js";
import { setKeepAliveIdleHandler, setNoKeepAliveHandler } from "../llm/cache-keepalive.js";
import { emit } from "../web/bus.js";
import { hasRecoverableChatTurn, lastActivityAtFromTurns, loadChatHistory } from "./chat-history.js";
import { isAgentSessionRunning } from "./session.js";
import { compressIdleSession } from "./summarize.js";

const IDLE_MS = 10 * 60_000;
const timers = new Map();

export function idleWaitMs({ lastActivityAt, now = Date.now() }) {
    const last = Date.parse(lastActivityAt || "");
    if (!Number.isFinite(last)) return null;
    return Math.max(0, last + IDLE_MS - now);
}

function cancel(chatId) {
    clearTimeout(timers.get(chatId));
    timers.delete(chatId);
}

function arm(chatId, delayMs) {
    cancel(chatId);
    const timer = setTimeout(() => {
        timers.delete(chatId);
        checkIdle(chatId);
    }, delayMs);
    timer.unref?.();
    timers.set(chatId, timer);
}

function checkIdle(chatId) {
    if (isAgentSessionRunning(chatId) || hasRecoverableChatTurn(chatId)) return;
    let wait = null;
    try {
        wait = idleWaitMs({ lastActivityAt: lastActivityAtFromTurns(loadChatHistory(chatId)) });
    } catch (err) {
        console.warn(`tabyBot: idle context check failed for ${chatId}:`, err?.message || err);
        return;
    }
    if (wait === null) return;
    if (wait > 0) {
        arm(chatId, wait);
        return;
    }
    void scheduleWork("cron", () => runIdleCompression(chatId), { sessionKey: chatId }).catch((err) =>
        console.warn(`tabyBot: idle context compression failed for ${chatId}:`, err?.message || err),
    );
}

async function runIdleCompression(chatId) {
    if (!(await compressIdleSession(chatId))) return;
    emit({ type: "turns_changed", conversationId: chatId });
}

export function requestIdleCompression(chatId) {
    if (!chatId) return;
    cancel(chatId);
    checkIdle(chatId);
}

export function deferIdleCompression(chatId) {
    if (chatId) arm(chatId, IDLE_MS);
}

export function startIdleCompaction() {
    setKeepAliveIdleHandler(requestIdleCompression);
    setNoKeepAliveHandler(deferIdleCompression);
}
