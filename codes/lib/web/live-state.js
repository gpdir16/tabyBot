import crypto from "node:crypto";

const states = new Map();
const origin = crypto.randomUUID();

function freshState(event) {
    return {
        origin,
        speaker: null,
        phase: "generating",
        detail: "",
        elapsedMs: null,
        text: "",
        tools: [],
        progress: [],
        intermediate: [],
        automated: Boolean(event?.automated),
        seq: 0,
        ...(event?.speaker ? { speaker: event.speaker } : {}),
    };
}

function ensureState(event) {
    const id = event.conversationId;
    let state = states.get(id);
    const speaker = event.speaker || null;
    if (!state) {
        state = freshState(event);
        states.set(id, state);
    } else if (speaker && state.speaker && state.speaker !== speaker) {
        state = freshState(event);
        states.set(id, state);
    }
    if (speaker) state.speaker = speaker;
    return state;
}

function cloneState(state) {
    return {
        ...state,
        tools: state.tools.map((tool) => ({ ...tool })),
        progress: state.progress.map((step) => (step && typeof step === "object" ? { ...step } : step)),
        intermediate: [...state.intermediate],
    };
}

function isSilentMarkedText(text) {
    const value = typeof text === "string" ? text.trim() : "";
    return value.startsWith("__SILENT__") || value.endsWith("__SILENT__");
}

function applyStatus(state, event) {
    if (event.phase) state.phase = event.phase;
    state.detail = event.detail || "";
    if (event.elapsedMs != null) state.elapsedMs = event.elapsedMs;
}

function applyDelta(state, event) {
    const offset = Number(event.offset) || 0;
    const text = String(event.text || "");
    if (offset === 0) state.text = text;
    else if (offset >= state.text.length) state.text += text;
    else state.text = `${state.text.slice(0, offset)}${text}`;
}

function applySay(state, event) {
    const text = String(event.text || "").trim();
    if (text && !isSilentMarkedText(text) && !state.intermediate.includes(text)) state.intermediate.push(text);
}

function applyTool(state, event) {
    const call = event.call || {};
    state.tools.push({ name: call.name || "", argsSummary: call.argsSummary || "" });
}

function applyToolProgress(state, event) {
    const toolCallId = String(event.toolCallId || "");
    if (!toolCallId) return;
    const phase = event.phase === "end" ? "end" : "start";
    const existing = state.tools.find((tool) => tool.toolCallId === toolCallId);
    if (existing) {
        existing.phase = phase;
        if (event.name) existing.name = String(event.name);
        return;
    }
    state.tools.push({ toolCallId, name: String(event.name || ""), phase });
}

function applyProgress(state, event) {
    state.progress = Array.isArray(event.steps) ? event.steps : [];
}

const HANDLERS = {
    status: applyStatus,
    delta: applyDelta,
    say: applySay,
    tool: applyTool,
    tool_progress: applyToolProgress,
    progress: applyProgress,
};

export function recordLiveEvent(event) {
    const id = typeof event?.conversationId === "string" ? event.conversationId : "";
    if (!id) return;
    if (event.type === "turn_done") {
        states.delete(id);
        return;
    }
    if (event.type === "ask" || event.type === "ask_resolved") {
        const state = ensureState(event);
        state.seq = Math.max(state.seq || 0, Number(event.seq) || 0);
        return;
    }
    const apply = HANDLERS[event.type];
    if (!apply) return;
    const state = ensureState(event);
    state.seq = Math.max(state.seq || 0, Number(event.seq) || 0);
    apply(state, event);
}

export function getLiveState(conversationId) {
    const state = states.get(conversationId);
    return state ? cloneState(state) : null;
}
