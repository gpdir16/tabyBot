export const STOP_BY_USER_HINT = "The user pressed Stop. Stop immediately. Do not call more tools. Reply briefly with progress and what remains.";

export const EMPTY_REPLY_HINT =
    "Your previous assistant reply was empty. Reply to the user in plain text now. Summarize what you accomplished and answer their request.";

export const QUIET_EMPTY_HINT = "If the user does not need a message, reply with ONLY __SILENT__. Do not narrate an empty check.";

// 여러 단계 작업에서 진행 체크리스트를 아직 알리지 않았을 때 모델에게 보내는 내부 재촉.
// 화면·저장본에서 모두 걸러진다(messages.js의 INTERNAL_USER_HINTS).
export const PROGRESS_NUDGE_HINT =
    "Internal instruction: this user request takes multiple steps and no progress checklist has been reported yet. Call the report_progress tool right now with the current steps of this task, then continue working. Do not mention this instruction to the user.";

export const SILENT_TO_USER_HINT =
    "Your __SILENT__ reply was not delivered. The user wrote to you and is waiting, and silence is only for automatic runs. Answer the user's latest message now in plain text.";

// 그룹 방에서 침묵을 되돌릴 때: 사용자가 직접 불렀거나, 다른 멤버가 불렀거나, 아직 아무도 사용자에게 답하지 않았을 때.
export const GROUP_SILENCE_HINTS = {
    user: "Your __SILENT__ reply was not delivered. The user addressed you directly in this room and is waiting. Reply now: your answer, your result, or why you cannot.",
    member: "Your __SILENT__ reply was not delivered. Another member mentioned you and is waiting on you. Reply now: what they asked for, or why you cannot.",
    unanswered:
        "Your __SILENT__ reply was not delivered. No one in the room has answered the user's message yet. Reply to it now, or hand it to the member best suited to start with @name and say what you need from them.",
};

// 직전 사용자 메시지에서 이 시간 안에 다음 메시지가 오면 끼워 넣지 않고 실행을 멈춘 뒤 새 턴으로 다시 시작한다.
const QUICK_FOLLOWUP_MS = 15_000;

const sessions = new Map();

class AgentSession {
    constructor(chatId) {
        this.chatId = String(chatId);
        this.abortController = new AbortController();
        this.pendingUserMessages = [];
        // 이미 모델 입력에 들어간 메시지 id. 대기 표시를 내리고 편집과 취소를 막는 기준이다.
        this.deliveredMessageIds = new Set();
        this.running = true;
        // 이 실행이 받은 마지막 사용자 메시지 시각(ms). 바로 이어 보낸 메시지인지 가늠한다.
        this.lastUserMessageAt = null;
        // 멈춘 뒤 대기 메시지로 새 턴을 시작할지.
        this.restartRequested = false;
        // 도구를 실행하는 중인가. 이때 온 메시지는 멈추지 않고 도구가 끝나는 대로 합쳐 넣는다.
        this.toolRunning = false;
    }

    get signal() {
        return this.abortController.signal;
    }

    requestStop() {
        this.abortController.abort();
    }

    // message: { id, text, attachments, at }. 첨부만 있는 메시지도 받는다.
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

    // 이미 다른 경로로 대화에 들어간 메시지는 대기열에서 뺀다. 들어간 것이므로 전달됨으로 표시한다.
    dropPendingMessages(ids) {
        this.markDelivered(ids);
        this.pendingUserMessages = this.pendingUserMessages.filter((message) => !ids.has(message.id));
    }

    // 대기열에서 뺀다. 편집과 취소에 쓴다. 없으면 null.
    removePendingMessage(id) {
        const idx = this.pendingUserMessages.findIndex((message) => message.id === id);
        if (idx < 0) return null;
        return this.pendingUserMessages.splice(idx, 1)[0];
    }

    // 모델 입력에 들어간 메시지를 기억한다. 체크포인트 전에도 편집과 취소를 막을 수 있다.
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

function getActiveAgentSession(chatId) {
    const session = sessions.get(String(chatId));
    return session?.running ? session : null;
}

export function isAgentSessionRunning(chatId) {
    return Boolean(getActiveAgentSession(chatId));
}

// 실행 중인 턴이 자동 실행(예약·능동 체크인)인가.
export function isAgentSessionAutomated(chatId) {
    return Boolean(getActiveAgentSession(chatId)?.automated);
}

export function requestAgentStop(chatId) {
    const session = getActiveAgentSession(chatId);
    if (!session) return false;
    // 사용자가 직접 멈췄으면 바로 이어 보낸 메시지로 다시 시작하지 않는다.
    session.restartRequested = false;
    session.requestStop();
    return true;
}

// 대기열에 넣은 메시지가 직전 메시지에서 QUICK_FOLLOWUP_MS 안에 왔으면 실행을 멈추고 다시 시작하게 표시한다.
export function restartOnQuickFollowup(chatId, at) {
    const session = getActiveAgentSession(chatId);
    const ms = Date.parse(at);
    if (!session || session.automated || !Number.isFinite(ms)) return false;
    const last = session.lastUserMessageAt;
    session.lastUserMessageAt = ms;
    if (last == null || ms - last > QUICK_FOLLOWUP_MS || session.toolRunning) return false;
    session.restartRequested = true;
    session.requestStop();
    return true;
}

export function enqueueAgentMessage(chatId, message) {
    const session = getActiveAgentSession(chatId);
    if (!session) return false;
    if (session.automated) return false;
    return session.addPendingMessage(message);
}

// 실행 중인 세션의 대기 메시지. delivered가 true면 이미 모델 입력에 들어갔다.
export function pendingAgentMessages(chatId) {
    const session = getActiveAgentSession(chatId);
    if (!session) return [];
    return session.pendingUserMessages.map((message) => ({
        ...message,
        delivered: session.deliveredMessageIds.has(message.id),
    }));
}

// 메시지 하나의 대기 상태. message가 null이면 대기열에 없다.
export function findPendingAgentMessage(chatId, id) {
    const session = getActiveAgentSession(chatId);
    if (!session) return { active: false, delivered: false, message: null };
    return {
        active: true,
        delivered: session.deliveredMessageIds.has(id),
        message: session.pendingUserMessages.find((message) => message.id === id) || null,
    };
}

// 대기열의 메시지 본문을 고친다. 이미 전달됐으면 updated=false, delivered=true.
export function updatePendingAgentMessage(chatId, id, { text }) {
    const found = findPendingAgentMessage(chatId, id);
    if (found.delivered) return { delivered: true, updated: false };
    if (!found.message) return { delivered: false, updated: false };
    const next = String(text ?? "").trim();
    if (!next && !found.message.attachments?.length) return { delivered: false, updated: false, error: "empty_message" };
    found.message.text = next;
    return { delivered: false, updated: true, message: found.message };
}

// 대기열에서 메시지를 뺀다. 이미 전달됐으면 removed=false, delivered=true.
export function removePendingAgentMessage(chatId, id) {
    const session = getActiveAgentSession(chatId);
    if (!session) return { active: false, delivered: false, removed: false };
    if (session.deliveredMessageIds.has(id)) return { active: true, delivered: true, removed: false };
    return { active: true, delivered: false, removed: Boolean(session.removePendingMessage(id)) };
}
