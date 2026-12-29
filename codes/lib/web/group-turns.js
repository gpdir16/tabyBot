import { getAgentByUuid } from "../agents-store.js";
import { cloneStoredMessage, loadChatHistory, newMessageId, userMessageIdsOf } from "../agent/chat-history.js";
import { replaceChatHistory } from "../agent/history/sessions.js";
import { writePreview } from "../agent/history/preview.js";
import { GROUP_SILENCE_HINTS, beginAgentSession, endAgentSession, enqueueAgentMessage, requestAgentStop } from "../agent/session.js";
import { ASK_CANCEL_USER_MESSAGE, cancelPendingAsk } from "../agent/user-ask.js";
import { loadUserConfig } from "../config-loader.js";
import { getGroup, listGroups, memberSessionKey, setGroupCursor } from "../groups-store.js";
import { formatAgentError, t } from "../i18n.js";
import { markUserActivity } from "../user-activity.js";
import { emit } from "./bus.js";
import { toDisplayTurns } from "./conversations.js";
import {
    FIRST_CATCH_UP_TURNS,
    calledBy,
    catchUpText,
    firstRound,
    formatLines,
    mustReply,
    newDiscussion,
    nextRound,
    pendingCalls,
    recordTurn,
} from "./group-policy.js";
import { runTurn } from "./turns.js";

const NOTICE_DETAIL_CHARS = 200;

const runs = new Map();

function agentName(uuid) {
    return getAgentByUuid(uuid)?.name || "Agent";
}

function membersOf(group) {
    return group.members.map((uuid) => ({ uuid, name: agentName(uuid) }));
}

function lang() {
    return loadUserConfig().language || "en";
}

/* ── 방의 화면 기록 ─────────────────────────────────────── */

function writeGroupTurns(groupId, turns) {
    replaceChatHistory(groupId, turns);
    writePreview(groupId, turns);
}

function appendUserTurn(groupId, message) {
    const turns = loadChatHistory(groupId);
    turns.push({
        at: message.at,
        messages: [
            {
                role: "user",
                id: message.id,
                content: message.text,
                at: message.at,
                ...(message.attachments.length ? { attachments: message.attachments } : {}),
                ...(message.replyTo ? { replyTo: message.replyTo } : {}),
            },
        ],
    });
    writeGroupTurns(groupId, turns);
}

function replyContext(replyTo, maxChars = 200) {
    const text = String(replyTo?.text ?? "")
        .replace(/\s+/g, " ")
        .trim();
    if (!text) return "";
    const clipped = text.length > maxChars ? `${text.slice(0, maxChars)}…` : text;
    const name = String(replyTo?.name ?? "").trim() || (replyTo?.role === "assistant" ? "assistant" : "user");
    return `[Replying to ${name}: ${clipped}] `;
}

function appendNotice(groupId, text) {
    const at = new Date().toISOString();
    const turns = loadChatHistory(groupId);
    turns.push({ id: newMessageId(), at, notice: true, messages: [{ role: "notice", content: text, at }] });
    writeGroupTurns(groupId, turns);
    emit({ type: "turns_changed", conversationId: groupId });
}

function mirrorRun(groupId, turnId, speaker, messages, { final, result }) {
    const turns = loadChatHistory(groupId);
    const idx = turns.findIndex((turn) => turn?.id === turnId);
    const record = {
        id: turnId,
        speaker,
        speakerName: agentName(speaker),
        at: idx >= 0 ? turns[idx].at : new Date().toISOString(),
        ...(final ? {} : { status: "in_progress" }),
        messages: messages.filter((m) => m?.role !== "user").map(cloneStoredMessage),
    };
    if (final && result?.stats) record.stats = result.stats;
    if (final && result?.deliveredAttachments?.length) record.attachments = result.deliveredAttachments;
    const visible = toDisplayTurns([record]).length > 0;
    if (!visible) {
        if (idx < 0) return;
        turns.splice(idx, 1);
    } else if (idx >= 0) turns[idx] = record;
    else turns.push(record);
    writeGroupTurns(groupId, turns);
}

/* ── 지난 차례 뒤의 발화 묶음 ─────────────────────────────── */

function turnEntries(turn) {
    if (turn?.notice) return [];
    const display = toDisplayTurns([turn])[0];
    if (!display) return [];
    const who = turn.speaker ? getAgentByUuid(turn.speaker)?.name || turn.speakerName || "Agent" : "User";
    const entries = [];
    for (const m of display.messages) {
        if (m.role === "ask") entries.push({ who: `${who} (asked the user)`, text: m.question });
        else if (m.role === "user" || m.role === "assistant") {
            const files = (m.attachments || []).map((a) => a.name);
            const text = String(m.content || "").trim();
            if (text || files.length) entries.push({ who, text: `${replyContext(m.replyTo)}${text}`, files });
        }
    }
    const delivered = (turn.attachments || []).map((a) => a?.name).filter(Boolean);
    if (delivered.length) {
        if (entries.length) entries.at(-1).files = [...(entries.at(-1).files || []), ...delivered];
        else entries.push({ who, text: "", files: delivered });
    }
    return entries;
}

function userAttachmentsOf(turns) {
    return turns.filter((turn) => !turn.speaker).flatMap((turn) => turn.messages.flatMap((m) => (m.role === "user" ? m.attachments || [] : [])));
}

function visibleTextOf(result) {
    if (!result) return "";
    const said = (result.turnMessages || [])
        .filter((m) => m?.role === "assistant")
        .flatMap((m) => toDisplayTurns([{ messages: [m] }])[0]?.messages || [])
        .map((m) => m.content || "");
    return said.join("\n").trim();
}

/* ── 차례 진행 ─────────────────────────────────────────── */

function silenceHintFor(d, uuid) {
    if (d.addressed.has(uuid)) return GROUP_SILENCE_HINTS.user;
    if (pendingCalls(d).includes(uuid)) return GROUP_SILENCE_HINTS.member;
    return GROUP_SILENCE_HINTS.unanswered;
}

async function runMember(groupId, group, d, agentUuid, run) {
    const agent = getAgentByUuid(agentUuid);
    if (!agent) return { skipped: true };
    const sessionKey = memberSessionKey(groupId, agentUuid);
    const turns = loadChatHistory(groupId);
    const cursor = group.cursors[agentUuid];
    const start = Number.isInteger(cursor) && cursor >= 0 ? Math.min(cursor, turns.length) : Math.max(0, turns.length - FIRST_CATCH_UP_TURNS);
    const fresh = turns.slice(start).filter((turn) => turn.speaker !== agentUuid);
    const entries = fresh.flatMap(turnEntries);
    if (!entries.length) return { skipped: true };

    loadChatHistory(sessionKey);
    beginAgentSession(sessionKey);
    setGroupCursor(groupId, agentUuid, turns.length);

    const must = mustReply(d, agentUuid);
    const caller = calledBy(d, agentUuid);
    const waitingOn = d.addressed.has(agentUuid) ? "user" : pendingCalls(d).includes(agentUuid) && caller ? agentName(caller) : null;
    const others = group.members
        .filter((uuid) => uuid !== agentUuid)
        .map((uuid) => ({ name: agentName(uuid), persona: getAgentByUuid(uuid)?.persona }));
    const turnId = newMessageId();
    let leftover = false;
    const result = await runTurn({
        sessionKey,
        agentId: agent.id,
        userText: catchUpText({
            groupName: group.name,
            me: { name: agent.name },
            others,
            lines: formatLines(entries),
            caller: waitingOn,
            mustReply: must,
        }),
        attachments: userAttachmentsOf(fresh),
        quietEmpty: !must,
        silenceHint: silenceHintFor(d, agentUuid),
        mirror: (messages, opts) => mirrorRun(groupId, turnId, agentUuid, messages, opts),
        onLeftover(messages) {
            leftover = true;
            const ids = new Set(messages.map((m) => m.id));
            const all = loadChatHistory(groupId);
            const first = all.findIndex((turn) => userMessageIdsOf(turn.messages).some((id) => ids.has(id)));
            if (first >= 0) setGroupCursor(groupId, agentUuid, first);
        },
    });
    if (!leftover) setGroupCursor(groupId, agentUuid, loadChatHistory(groupId).length);
    if (run.injected === agentUuid && leftover) run.injected = null;
    const text = visibleTextOf(result);
    const visible = !result?.error && Boolean(text || result?.deliveredAttachments?.length);
    return { result, visible, text };
}

function failureDetail(result) {
    const raw = result?.errorDetail ? formatAgentError(new Error(result.errorDetail), lang()) : t(result?.error || "agent_error", lang());
    const line = String(raw || "")
        .split("\n")[0]
        .trim();
    return line.length > NOTICE_DETAIL_CHARS ? `${line.slice(0, NOTICE_DETAIL_CHARS)}…` : line;
}

function openRestartedDiscussion(run, group) {
    const { text } = run.restart;
    run.restart = null;
    const members = membersOf(group);
    const d = newDiscussion(firstRound(text, members));
    const seed = run.seed;
    run.seed = null;
    if (seed && d.queue.includes(seed.uuid)) {
        d.queue = d.queue.filter((uuid) => uuid !== seed.uuid);
        recordTurn(d, seed.uuid, { visible: seed.visible, text: seed.text, members });
    }
    run.discussion = d;
}

async function runGroup(groupId, run) {
    const session = beginAgentSession(groupId);
    emit({ type: "conversations_changed" });
    try {
        while (!run.stopped && !session.isAborted()) {
            const group = getGroup(groupId);
            if (!group) break;
            if (run.restart) openRestartedDiscussion(run, group);
            const d = run.discussion;
            if (!d) break;

            if (!d.queue.length) {
                const next = nextRound(d);
                if (!next.done) continue;
                if (next.capped) {
                    const names = pendingCalls(d)
                        .filter((uuid) => group.members.includes(uuid))
                        .map(agentName)
                        .join(", ");
                    if (names) appendNotice(groupId, t("group_capped", lang(), { names }));
                }
                run.discussion = null;
                continue;
            }

            const uuid = d.queue.shift();
            if (!group.members.includes(uuid) || d.failed.has(uuid)) continue;
            run.current = uuid;
            run.injected = null;
            const out = await runMember(groupId, group, d, uuid, run);
            run.current = null;
            if (run.dropped === uuid) {
                run.dropped = null;
                continue;
            }
            if (out.skipped) continue;
            const { result, visible, text } = out;
            if (run.stopped || result?.error === "stopped_by_user") break;

            if (result?.error) {
                d.failed.add(uuid);
                appendNotice(groupId, t("group_member_failed", lang(), { name: agentName(uuid), detail: failureDetail(result) }));
            }
            if (run.restart) {
                if (run.injected === uuid) run.seed = { uuid, visible, text };
                continue;
            }
            recordTurn(d, uuid, { visible, text, members: membersOf(group) });
        }
    } catch (err) {
        console.error("Group turn error:", err?.stack || err);
    } finally {
        runs.delete(groupId);
        endAgentSession(groupId);
        emit({ type: "conversations_changed" });
    }
}

export function dispatchGroupMessage({ groupId, id = null, userText, attachments = [], replyTo = null }) {
    markUserActivity();
    const group = getGroup(groupId);
    const message = {
        id: id || newMessageId(),
        text: String(userText || "").trim(),
        attachments,
        at: new Date().toISOString(),
        ...(replyTo ? { replyTo } : {}),
    };
    if (!group) return { id: message.id, duplicate: true };
    if (loadChatHistory(groupId).some((turn) => userMessageIdsOf(turn.messages).includes(message.id))) return { id: message.id, duplicate: true };
    appendUserTurn(groupId, message);

    const run = runs.get(groupId);
    if (run) {
        const { responders } = firstRound(message.text, membersOf(group));
        if (run.current && responders.includes(run.current)) {
            const key = memberSessionKey(groupId, run.current);
            if (enqueueAgentMessage(key, { ...message, text: `[Group chat: ${group.name}] User: ${replyContext(message.replyTo)}${message.text}` })) {
                cancelPendingAsk(key, ASK_CANCEL_USER_MESSAGE);
                run.injected = run.current;
            }
        }
        run.restart = { text: message.text };
        return { id: message.id, queued: true };
    }
    const next = {
        discussion: newDiscussion(firstRound(message.text, membersOf(group))),
        current: null,
        stopped: false,
        restart: null,
        seed: null,
        injected: null,
    };
    runs.set(groupId, next);
    void runGroup(groupId, next);
    return { id: message.id, queued: false };
}

export function stopGroup(groupId) {
    const run = runs.get(groupId);
    if (!run) return false;
    run.stopped = true;
    run.discussion = null;
    run.restart = null;
    requestAgentStop(groupId);
    if (run.current) requestAgentStop(memberSessionKey(groupId, run.current));
    else emit({ type: "turn_done", conversationId: groupId, text: null, stats: null, error: null, stopped: true });
    return true;
}

export function memberSessionsForRecovery() {
    return listGroups().flatMap((group) =>
        group.members
            .map((agentUuid) => ({ agentUuid, agent: getAgentByUuid(agentUuid) }))
            .filter(({ agent }) => agent)
            .map(({ agentUuid, agent }) => {
                const turnId = newMessageId();
                return {
                    sessionKey: memberSessionKey(group.id, agentUuid),
                    agentId: agent.id,
                    mirror: (messages, opts) => mirrorRun(group.id, turnId, agentUuid, messages, opts),
                };
            }),
    );
}

export function prepareAgentRemoval(agentUuid) {
    for (const [groupId, run] of runs) {
        const d = run.discussion;
        if (d) {
            d.queue = d.queue.filter((uuid) => uuid !== agentUuid);
            d.failed.add(agentUuid);
        }
        if (run.current === agentUuid) {
            run.dropped = agentUuid;
            requestAgentStop(memberSessionKey(groupId, agentUuid));
        }
    }
}

export function afterAgentRemoved(name, touched) {
    for (const { id, removed } of touched) {
        if (removed) {
            stopGroup(id);
            continue;
        }
        appendNotice(id, t("group_member_left", lang(), { name }));
    }
}
