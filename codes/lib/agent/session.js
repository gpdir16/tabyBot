export const STOP_BY_USER_HINT = "The user pressed Stop. Stop immediately. Do not call more tools. Reply briefly with progress and what remains.";

export const EMPTY_REPLY_HINT =
    "Your previous assistant reply was empty. Reply to the user in plain text now. Summarize what you accomplished and answer their request.";

export const QUIET_EMPTY_HINT = "If the user does not need a message, reply with ONLY __SILENT__. Do not narrate an empty check.";

export const PROGRESS_NUDGE_HINT =
    "Internal instruction: this user request takes multiple steps and no progress checklist has been reported yet. Call the report_progress tool right now with the current steps of this task, then continue working. Do not mention this instruction to the user.";

export const SILENT_TO_USER_HINT =
    "Your __SILENT__ reply was not delivered. The user wrote to you and is waiting, and silence is only for automatic runs. Answer the user's latest message now in plain text.";

export const GROUP_SILENCE_HINTS = {
    user: "Your __SILENT__ reply was not delivered. The user addressed you directly in this room and is waiting. Reply now: your answer, your result, or why you cannot.",
    member: "Your __SILENT__ reply was not delivered. Another member mentioned you and is waiting on you. Reply now: what they asked for, or why you cannot.",
    unanswered:
        "Your __SILENT__ reply was not delivered. No one in the room has answered the user's message yet. Reply to it now, or hand it to the member best suited to start with @name and say what you need from them.",
};

const sessions = new Map();

class AgentSession {
    constructor(chatId) {
        this.chatId = String(chatId);
        this.abortController = new AbortController();
        this.pendingUserMessages = [];
        this.deliveredMessageIds = new Set();
        this.running = true;
        this.toolRunning = false;
    }

    get signal() {
        return this.abortController.signal;
    }

    requestStop() {
        this.abortController.abort();
    }

    addPendingMessage(message) {
        const text = String(message?.text || "").trim();
        const attachments = Array.isArray(message?.attachments) ? message.attachments : [];
        if (!text && !attachments.length) return false;
        this.pendingUserMessages.push({ ...message, text, attachments });
        return true;
    }

    hasPendingMessages() {
        return this.pendingUserMessages.length > 0;
    }

    drainPendingMessages() {
        return this.pendingUserMessages.splice(0);
    }

    pendingMessageIds() {
        return this.pendingUserMessages.map((message) => message.id).filter(Boolean);
    }

    dropPendingMessages(ids) {
        this.markDelivered(ids);
        this.pendingUserMessages = this.pendingUserMessages.filter((message) => !ids.has(message.id));
    }

    removePendingMessage(id) {
        const idx = this.pendingUserMessages.findIndex((message) => message.id === id);
        if (idx < 0) return null;
        return this.pendingUserMessages.splice(idx, 1)[0];
    }

    markDelivered(ids) {
        for (const id of ids || []) if (id) this.deliveredMessageIds.add(id);
    }

    isAborted() {
        return this.signal.aborted;
    }
}

export function beginAgentSession(chatId, { automated = null } = {}) {
    const key = String(chatId);
    const existing = sessions.get(key);
    if (existing?.running) {
        if (automated != null) existing.automated = automated;
        return existing;
    }
    const session = new AgentSession(key);
    session.automated = automated === true;
    sessions.set(key, session);
    return session;
}

export function endAgentSession(chatId) {
    sessions.delete(String(chatId));
}

export function hasRunningAgentSessions() {
    return sessions.size > 0;
}

function getActiveAgentSession(chatId) {
    const session = sessions.get(String(chatId));
    return session?.running ? session : null;
}

export function isAgentSessionRunning(chatId) {
    return Boolean(getActiveAgentSession(chatId));
}

export function isAgentSessionAutomated(chatId) {
    return Boolean(getActiveAgentSession(chatId)?.automated);
}

export function requestAgentStop(chatId) {
    const session = getActiveAgentSession(chatId);
    if (!session) return false;
    session.requestStop();
    return true;
}

export function enqueueAgentMessage(chatId, message) {
    const session = getActiveAgentSession(chatId);
    if (!session) return false;
    if (session.automated) return false;
    return session.addPendingMessage(message);
}

export function pendingAgentMessages(chatId) {
    const session = getActiveAgentSession(chatId);
    if (!session) return [];
    return session.pendingUserMessages.map((message) => ({
        ...message,
        delivered: session.deliveredMessageIds.has(message.id),
    }));
}

export function findPendingAgentMessage(chatId, id) {
    const session = getActiveAgentSession(chatId);
    if (!session) return { active: false, delivered: false, message: null };
    return {
        active: true,
        delivered: session.deliveredMessageIds.has(id),
        message: session.pendingUserMessages.find((message) => message.id === id) || null,
    };
}

export function updatePendingAgentMessage(chatId, id, { text }) {
    const found = findPendingAgentMessage(chatId, id);
    if (found.delivered) return { delivered: true, updated: false };
    if (!found.message) return { delivered: false, updated: false };
    const next = String(text ?? "").trim();
    if (!next && !found.message.attachments?.length) return { delivered: false, updated: false, error: "empty_message" };
    found.message.text = next;
    return { delivered: false, updated: true, message: found.message };
}

export function removePendingAgentMessage(chatId, id) {
    const session = getActiveAgentSession(chatId);
    if (!session) return { active: false, delivered: false, removed: false };
    if (session.deliveredMessageIds.has(id)) return { active: true, delivered: true, removed: false };
    return { active: true, delivered: false, removed: Boolean(session.removePendingMessage(id)) };
}
