import crypto from "node:crypto";
import { emit } from "../web/bus.js";
import { parseMemberKey } from "../groups-store.js";
import { clearTodoWaiting, markTodoWaiting } from "../todos/store.js";
import { createSecret, deleteOnceSecrets, findSecretIdByName, updateSecret } from "../secrets/store.js";
import { placeholderFor } from "../secrets/vault.js";

const pendingAsks = new Map();

export const ASK_CANCEL_USER_MESSAGE = "user_sent_message";
const USER_MESSAGE_NOTE =
    "The user did not answer. They sent a new chat message instead, which follows. Read it and follow it; it may change or cancel what you were doing. Do not re-ask the same question unless that message still needs it.";

function settle(entry, result) {
    if (entry.settled) return false;
    entry.settled = true;
    pendingAsks.delete(entry.key);
    if (entry.todoId && clearTodoWaiting(entry.todoId, entry.id)) emit({ type: "todos_changed" });
    entry.resolve(result);
    return true;
}

const SECRET_SAVED = "__SECRET_SAVED__";

const onceSecretsBySession = new Map();
const ONCE_SUFFIX = " (one-time)";

function onceSecretName(name) {
    return `${name.slice(0, 60 - ONCE_SUFFIX.length).trim()}${ONCE_SUFFIX}`;
}

export function purgeOnceSecrets(sessionKey) {
    const key = String(sessionKey);
    const ids = onceSecretsBySession.get(key);
    if (!ids?.size) return 0;
    onceSecretsBySession.delete(key);
    return deleteOnceSecrets([...ids]);
}
const SECRET_MASK = "••••••••";

function settleAndNotify(entry, result) {
    if (!settle(entry, result)) return false;
    const answer = result === SECRET_SAVED ? SECRET_MASK : String(result ?? "");
    emit({ type: "ask_resolved", conversationId: entry.key, askId: entry.id, answer });
    return true;
}

export function resolvePendingAskByAskId(askId, { choiceIndex = null, text = "" } = {}) {
    for (const entry of pendingAsks.values()) {
        if (entry.id !== String(askId)) continue;
        if (entry.secret) return settleSecretAsk(entry, text);
        return settleAsk(entry, choiceIndex, text);
    }
    return null;
}

function settleSecretAsk(entry, value) {
    if (entry.settled) return null;
    const once = entry.secret.once === true;
    const name = once ? onceSecretName(entry.secret.name) : entry.secret.name;
    const existing = findSecretIdByName(name);
    if (existing) updateSecret(existing, { value: String(value ?? "") });
    entry.secret.id = existing || createSecret({ name, value: String(value ?? ""), once });
    if (once) {
        if (!onceSecretsBySession.has(entry.key)) onceSecretsBySession.set(entry.key, new Set());
        onceSecretsBySession.get(entry.key).add(entry.secret.id);
    }
    return settleAndNotify(entry, SECRET_SAVED) ? SECRET_MASK : null;
}

function settleAsk(entry, choiceIndex, text) {
    let answer;
    if (choiceIndex !== null && Number.isInteger(choiceIndex)) {
        answer = entry.options[choiceIndex] ?? String(text || "").trim();
    } else {
        answer = String(text || "").trim();
    }
    if (!answer) return null;
    return settleAndNotify(entry, answer) ? answer : null;
}

function visibleConversation(key) {
    const member = parseMemberKey(key);
    return member ? { conversationId: member.groupId, speaker: member.agentUuid } : { conversationId: key };
}

export function listPendingAsks() {
    return [...pendingAsks.values()]
        .filter((e) => !e.settled)
        .map((e) => ({
            ...visibleConversation(e.key),
            askId: e.id,
            question: e.question,
            options: e.options,
            todoId: e.todoId || undefined,
            secret: e.secret?.name,
            ...(e.confirm ? { confirm: true } : {}),
        }));
}

export function attachAskToToolCall(ctx, ask) {
    if (ctx?.toolCall) ctx.toolCall.ask = ask;
    ctx?.onAskCreated?.();
}

export function cancelPendingAsk(sessionKey, reason = "aborted") {
    const entry = pendingAsks.get(String(sessionKey));
    if (!entry) return false;
    return settleAndNotify(entry, `__CANCELLED__:${reason}`);
}

export function askUser({ sessionKey, question, options = [], todoId = null, secret = null, confirm = false, onCreate = null }) {
    const key = String(sessionKey);
    cancelPendingAsk(key, "superseded");

    const entry = {
        key,
        id: crypto.randomBytes(6).toString("hex"),
        question: String(question),
        options: options.map((o) => String(o)),
        todoId: todoId ? String(todoId) : null,
        secret: secret ? { name: secret.name, id: null, once: secret.once === true } : null,
        confirm: confirm === true,
        settled: false,
        resolve: null,
    };

    const promise = new Promise((resolve) => {
        entry.resolve = resolve;
    });

    pendingAsks.set(key, entry);
    if (entry.todoId && markTodoWaiting(entry.todoId, { askId: entry.id, question: entry.question, convId: key })) emit({ type: "todos_changed" });
    emit({
        type: "ask",
        conversationId: key,
        askId: entry.id,
        question: entry.question,
        options: entry.options,
        todoId: entry.todoId || undefined,
        secret: entry.secret?.name,
        ...(entry.confirm ? { confirm: true } : {}),
    });
    onCreate?.({
        askId: entry.id,
        question: entry.question,
        options: entry.options,
        secret: entry.secret?.name || null,
        ...(entry.confirm ? { confirm: true } : {}),
    });

    return promise.then((raw) => {
        if (raw === SECRET_SAVED) {
            return {
                ok: true,
                saved: true,
                name: entry.secret.name,
                placeholder: placeholderFor(entry.secret.id),
                ...(entry.secret.once ? { note: "One-time value: usable only until this turn ends, then deleted from the vault." } : {}),
            };
        }
        if (raw === `__CANCELLED__:${ASK_CANCEL_USER_MESSAGE}`) return { error: ASK_CANCEL_USER_MESSAGE, text: null, note: USER_MESSAGE_NOTE };
        if (typeof raw === "string" && raw.startsWith("__CANCELLED__:")) return { error: raw.slice(14), text: null };
        return { text: raw };
    });
}
