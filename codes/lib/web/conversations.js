import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { readJsonFile } from "../atomic-file.js";
import { firstAgentId, getAgentByUuid, listAgents } from "../agents-store.js";
import { isGroupId, listGroups, parseMemberKey } from "../groups-store.js";
import { isAgentSessionAutomated, isAgentSessionRunning, pendingAgentMessages, findPendingAgentMessage } from "../agent/session.js";
import { loadManifest, saveManifest } from "../agent/history/files.js";
import {
    conversationDir,
    lastActivityAtFromTurns,
    loadChatHistory,
    loadFullChatHistory,
    markChatRead,
    previewSnippetFromTurns,
    stripMarkdownForPreview,
} from "../agent/chat-history.js";
import {
    PENDING_USER_PREFIX,
    isScheduledTurnText,
    isStandalonePendingTurn,
    splitMessageBubbles,
    stripAttachedFiles,
    userMessageIdsOf,
} from "../agent/history/messages.js";
import { isInternalHintText, isSilentMarkedText, deliveredAttachmentsFromMessages } from "../agent/history/messages.js";
import { getLiveState } from "./live-state.js";

function manifestPath(id) {
    const dir = conversationDir(id);
    return dir ? path.join(dir, "manifest.json") : null;
}

function isValidId(id) {
    return Boolean(conversationDir(id)) && !parseMemberKey(id);
}

export function isAgentThreadId(id) {
    return Boolean(getAgentByUuid(id));
}

export function ensureConversation(id) {
    if (!isValidId(id)) return null;
    if (!readMeta(id)) loadChatHistory(id);
    return readMeta(id);
}

function statTime(file, key = "mtimeMs") {
    try {
        return fs.statSync(file)[key];
    } catch {
        return 0;
    }
}

function toIso(ms) {
    return ms ? new Date(ms).toISOString() : null;
}

function readMeta(id) {
    const mPath = manifestPath(id);
    const dir = conversationDir(id);
    if (!mPath || !dir) return null;
    const manifest = loadManifest(id);
    if (!manifest?.activeSessionId) return null;
    const createdAt = statTime(mPath, "birthtimeMs") || statTime(mPath);
    let lastActivityAt = typeof manifest.lastActivityAt === "string" ? manifest.lastActivityAt : "";
    let turnsCache = null;
    const ensureTurns = () => (turnsCache ??= loadChatHistory(id));
    let manifestDirty = false;
    if (!lastActivityAt) {
        try {
            lastActivityAt = lastActivityAtFromTurns(ensureTurns());
            if (lastActivityAt) {
                manifest.lastActivityAt = lastActivityAt;
                manifestDirty = true;
            }
        } catch {
            /* 세션 읽기 실패 시 mtime으로 폴백한다 */
        }
    }
    const updatedAt = lastActivityAt || toIso(Math.max(statTime(mPath), statTime(path.join(dir, "sessions", `${manifest.activeSessionId}.json`))));
    let preview = typeof manifest.preview === "string" ? stripMarkdownForPreview(manifest.preview) : "";
    if (!preview) {
        try {
            preview = previewSnippetFromTurns(ensureTurns());
        } catch {
            preview = "";
        }
    }
    if (preview && manifest.preview !== preview) {
        manifest.preview = preview;
        manifestDirty = true;
    }
    if (manifestDirty) {
        try {
            saveManifest(id, manifest);
        } catch {
            /* 목록 응답은 유지 */
        }
    }
    return {
        id,
        preview: typeof preview === "string" ? preview : "",
        agentId: getAgentByUuid(id)?.id || (isGroupId(id) ? null : firstAgentId()),
        ...(isGroupId(id) ? { group: true } : {}),
        createdAt: toIso(createdAt),
        updatedAt: toIso(updatedAt),
        running: isAgentSessionRunning(id),
        runningAutomated: isAgentSessionAutomated(id) || undefined,
        unread: Math.max(0, Number(manifest.unread) || 0),
    };
}

export function markConversationRead(id) {
    if (!isValidId(id)) return false;
    return markChatRead(id);
}

function threadIds() {
    return [...listAgents().map((a) => a.uuid), ...listGroups().map((g) => g.id)];
}

export function listConversations() {
    const metas = [];
    for (const id of threadIds()) {
        const meta = readMeta(id);
        if (meta) metas.push(meta);
    }
    metas.sort((a, b) => String(b.updatedAt || "").localeCompare(String(a.updatedAt || "")));
    return metas;
}

export function hasConversation(id) {
    return Boolean(conversationDir(id) && readMeta(id));
}

export function getConversationMeta(id) {
    if (!isValidId(id)) return null;
    return readMeta(id);
}

export function getConversationDetail(id, preloadedMeta = null) {
    const meta = preloadedMeta || getConversationMeta(id);
    if (!meta) return null;
    let turns = [];
    try {
        turns = loadFullChatHistory(id);
    } catch {
        turns = [];
    }
    return { ...meta, turns: toDisplayTurns(turns), pendingMessages: pendingMessagesOf(id), live: getLiveState(id) };
}

/* 구간 읽기: 최근 대화만 화면에 보낸다. */

const SESSION_TURNS_CACHE_MAX_BYTES = 16 * 1024 * 1024;
const SESSION_TURNS_CACHE_MAX_FILE = 8 * 1024 * 1024;
const SESSION_TURNS_CACHE_MAX_FILES = 4;
const LATEST_TAIL_RAW = 240;
const sessionTurnsCache = new Map();
let sessionTurnsCacheBytes = 0;

function readSessionTurns(file) {
    let stat;
    try {
        stat = fs.statSync(file);
    } catch {
        return [];
    }
    const hit = sessionTurnsCache.get(file);
    if (hit && hit.mtimeMs === stat.mtimeMs && hit.size === stat.size) return hit.turns;
    if (hit) {
        sessionTurnsCache.delete(file);
        sessionTurnsCacheBytes -= hit.size;
    }
    const data = readJsonFile(file, {});
    const turns = Array.isArray(data?.turns) ? data.turns : [];
    if (stat.size <= SESSION_TURNS_CACHE_MAX_FILE) {
        sessionTurnsCache.set(file, { mtimeMs: stat.mtimeMs, size: stat.size, turns });
        sessionTurnsCacheBytes += stat.size;
        while (sessionTurnsCache.size > SESSION_TURNS_CACHE_MAX_FILES || sessionTurnsCacheBytes > SESSION_TURNS_CACHE_MAX_BYTES) {
            const oldest = sessionTurnsCache.keys().next().value;
            if (oldest == null) break;
            const entry = sessionTurnsCache.get(oldest);
            sessionTurnsCache.delete(oldest);
            sessionTurnsCacheBytes -= entry?.size || 0;
        }
    }
    return turns;
}

function sessionFilesNewestFirst(id) {
    const root = conversationDir(id);
    const manifest = loadManifest(id);
    if (!root || !Array.isArray(manifest?.sessions) || !manifest.sessions.length) return [];
    const activeId = manifest.activeSessionId;
    return manifest.sessions
        .filter((s) => s?.file)
        .slice()
        .sort((a, b) => {
            if (a.id === activeId) return -1;
            if (b.id === activeId) return 1;
            return String(b.startedAt || "").localeCompare(String(a.startedAt || ""));
        })
        .map((s) => ({ ...s, absolutePath: path.join(root, s.file) }));
}

function turnKey(turn) {
    const first = turn?.messages?.[0];
    const content = typeof first?.content === "string" ? first.content.length : 0;
    return `${turn?.at || ""}|${turn?.status || ""}|${(turn?.messages || []).length}|${first?.id || ""}|${content}`;
}

function prependUnique(older, newer) {
    if (!older?.length) return newer;
    const seen = new Set((newer || []).map(turnKey));
    const out = [];
    for (const turn of older) {
        const key = turnKey(turn);
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(turn);
    }
    return out.length ? [...out, ...newer] : newer;
}

function safeLoadChatHistory(id) {
    try {
        return loadChatHistory(id);
    } catch {
        return [];
    }
}

function latestDisplaySlice(list, size) {
    let amount = Math.min(list.length, LATEST_TAIL_RAW);
    for (;;) {
        const slice = list.slice(list.length - amount);
        const out = toDisplayTurns(slice);
        if (out.length >= size || amount >= list.length) return { display: out, tailLength: amount };
        amount = Math.min(list.length, amount * 4);
    }
}

function loadAllTurns(id, sessions) {
    let raw = [];
    let used = 0;
    if (sessions.length) {
        for (const session of sessions) {
            raw = prependUnique(readSessionTurns(session.absolutePath), raw);
            used += 1;
        }
    } else {
        raw = safeLoadChatHistory(id);
    }
    return { raw, used, display: toDisplayTurns(raw), tailLength: raw.length };
}

function loadTailTurns(id, sessions, { size, skip, need }) {
    if (!sessions.length) {
        const raw = safeLoadChatHistory(id);
        if (skip !== 0) return { raw, used: 0, display: toDisplayTurns(raw), tailLength: raw.length };
        const tail = latestDisplaySlice(raw, size);
        return { raw, used: 0, display: tail.display, tailLength: tail.tailLength };
    }
    let raw = [];
    let used = 0;
    let display = [];
    let tailLength = 0;
    for (const session of sessions) {
        raw = prependUnique(readSessionTurns(session.absolutePath), raw);
        used += 1;
        if (skip === 0) {
            const tail = latestDisplaySlice(raw, size);
            display = tail.display;
            tailLength = tail.tailLength;
        } else {
            display = toDisplayTurns(raw);
            tailLength = raw.length;
        }
        if (display.length >= need) break;
    }
    return { raw, used, display, tailLength };
}

function windowBounds({ available, size, skip, aroundIndex }) {
    if (aroundIndex != null) {
        const start = Math.max(0, Math.min(aroundIndex - Math.floor(size * 0.75), available - size));
        return { start, end: Math.min(available, start + size) };
    }
    const end = Math.max(0, available - skip);
    return { start: Math.max(0, end - size), end };
}

function fileStamp(filePath) {
    try {
        const st = fs.statSync(filePath);
        return [st.mtimeMs, st.size];
    } catch {
        return null;
    }
}

function windowFingerprint({ id, size, skip, aroundIndex, used, sessions, meta, pending, live }) {
    return JSON.stringify({
        id,
        limit: size,
        before: skip,
        around: aroundIndex,
        used,
        sessions: sessions.slice(0, used).map((s) => [s.id, ...(fileStamp(s.absolutePath) || [0, 0])]),
        manifest: fileStamp(path.join(conversationDir(id), "manifest.json")),
        running: meta.running,
        runningAutomated: meta.runningAutomated,
        unread: meta.unread,
        updatedAt: meta.updatedAt,
        pending: pending.map((p) => [p.id, p.delivered, p.text, p.at]),
        live,
    });
}

export function getConversationWindow(id, { limit = 40, before = 0, around = null } = {}, preloadedMeta = null) {
    if (!isValidId(id)) return null;
    const meta = preloadedMeta || getConversationMeta(id);
    if (!meta) return null;
    const size = Math.min(100, Math.max(1, Math.floor(Number(limit) || 40)));
    const skip = Math.max(0, Math.floor(Number(before) || 0));
    const need = skip + size;
    const sessions = sessionFilesNewestFirst(id);
    const aroundIndex = around == null || around === "" ? null : Math.max(0, Math.floor(Number(around) || 0));
    const { raw, used, display, tailLength } = aroundIndex != null ? loadAllTurns(id, sessions) : loadTailTurns(id, sessions, { size, skip, need });

    const available = display.length;
    const { start, end } = windowBounds({ available, size, skip, aroundIndex });
    const turns = display.slice(start, end);
    const hasOlder = aroundIndex != null ? start > 0 : start > 0 || used < sessions.length || (skip === 0 && tailLength < raw.length);
    const pending = pendingMessagesOf(id);
    const live = getLiveState(id);
    const fingerprint = windowFingerprint({ id, size, skip, aroundIndex, used, sessions, meta, pending, live });
    const etag = crypto.createHash("sha1").update(fingerprint).digest("base64url").slice(0, 20);

    return {
        ...meta,
        turns,
        pendingMessages: pending,
        live,
        newer: aroundIndex != null ? available - end : skip,
        hasOlder,
        ...(aroundIndex != null ? { turnStart: start } : {}),
        etag,
    };
}

function activityTurnSummary(turn) {
    const firstUser = (turn?.messages || []).find((m) => m?.role === "user" && typeof m.content === "string");
    return {
        at: turn?.at || null,
        status: turn?.status || null,
        stats: turn?.stats || null,
        verification: turn?.verification || null,
        scheduled: Boolean(firstUser && isScheduledTurnText(firstUser.content)),
    };
}

export function getActivityWindow(id, { limit = 40, before = 0 } = {}, preloadedMeta = null) {
    if (!isValidId(id)) return null;
    const meta = preloadedMeta || getConversationMeta(id);
    if (!meta) return null;
    let raw;
    try {
        raw = loadFullChatHistory(id);
    } catch {
        raw = [];
    }
    const size = Math.min(100, Math.max(1, Math.floor(Number(limit) || 40)));
    const skip = Math.max(0, Math.floor(Number(before) || 0));
    const end = Math.max(0, raw.length - skip);
    const start = Math.max(0, end - size);
    return {
        ...meta,
        turns: raw.slice(start, end).map(activityTurnSummary),
        newer: skip,
        hasOlder: start > 0,
        turnStart: start,
        total: raw.length,
    };
}

function pendingMessagesOf(id) {
    if (isGroupId(id)) return [];
    const queued = new Map(
        pendingAgentMessages(id)
            .filter((message) => message?.id)
            .map((message) => [message.id, message]),
    );
    let turns = [];
    try {
        turns = loadChatHistory(id);
    } catch {
        turns = [];
    }
    const out = [];
    for (const turn of turns) {
        if (!isStandalonePendingTurn(turn)) continue;
        const stored = turn.messages[0];
        if (!stored?.id) continue;
        const queuedMessage = queued.get(stored.id);
        out.push(
            publicPendingMessage(
                {
                    ...stored,
                    ...(queuedMessage?.text != null ? { text: queuedMessage.text } : {}),
                    ...(queuedMessage?.attachments ? { attachments: queuedMessage.attachments } : {}),
                    at: queuedMessage?.at || stored.at || turn.at || null,
                },
                queuedMessage ? queuedMessage.delivered : findPendingAgentMessage(id, stored.id).delivered,
            ),
        );
        queued.delete(stored.id);
    }
    for (const message of queued.values()) out.push(publicPendingMessage(message, message.delivered));
    return out;
}

function publicPendingMessage(message, delivered) {
    const publicAttachments = publicMessage({ attachments: message.attachments })?.attachments || [];
    return {
        id: message.id,
        text: String(message.text ?? message.content ?? ""),
        attachments: publicAttachments,
        ...(message.replyTo ? { replyTo: message.replyTo } : {}),
        at: message.at || null,
        delivered: delivered === true,
    };
}

export function searchMessages(query, { limit = 30 } = {}) {
    const q = String(query || "")
        .trim()
        .toLowerCase();
    if (!q) return [];
    const hits = [];
    for (const id of threadIds()) {
        let turns;
        try {
            turns = toDisplayTurns(loadFullChatHistory(id));
        } catch {
            continue;
        }
        for (let t = turns.length - 1; t >= 0; t--) {
            const messages = turns[t].messages || [];
            for (let m = messages.length - 1; m >= 0; m--) {
                const msg = messages[m];
                const text = typeof msg.content === "string" ? msg.content : "";
                const idx = text.toLowerCase().indexOf(q);
                if (idx === -1) continue;
                const from = Math.max(0, idx - 60);
                const to = Math.min(text.length, idx + q.length + 60);
                hits.push({
                    conversationId: id,
                    turnIndex: t,
                    messageIndex: m,
                    role: msg.role,
                    at: msg.at || turns[t].at || null,
                    snippet: `${from ? "…" : ""}${text.slice(from, to).replace(/\s+/g, " ")}${to < text.length ? "…" : ""}`,
                });
                if (hits.length >= limit * 4) break;
            }
            if (hits.length >= limit * 4) break;
        }
        if (hits.length >= limit * 4) break;
    }
    hits.sort((a, b) => String(b.at || "").localeCompare(String(a.at || "")));
    return hits.slice(0, limit);
}

function publicMessage(message) {
    if (!message?.attachments) return message;
    return {
        ...message,
        attachments: message.attachments.map(({ filePath, ...rest }) => rest),
    };
}

const withTime = (m) => (m.at ? { at: m.at } : {});

function isDuplicateOfQueued(turn, absorbedIds, legacyQueuedSeen) {
    if (!isStandalonePendingTurn(turn)) return false;
    const message = turn.messages[0];
    if (message.id) return absorbedIds.has(message.id);
    return typeof message.content === "string" && legacyQueuedSeen.has(stripAttachedFiles(message.content).trim());
}

function toolResultsOf(messages) {
    const results = new Map();
    for (const m of messages || []) {
        if (m?.role !== "tool" || !m.tool_call_id) continue;
        try {
            results.set(m.tool_call_id, JSON.parse(m.content));
        } catch {
            results.set(m.tool_call_id, null);
        }
    }
    return results;
}

function parseToolArgs(tc) {
    try {
        return JSON.parse(tc?.function?.arguments || "{}");
    } catch {
        return null;
    }
}

function askMessageFromToolCall(tc, result, at) {
    const name = tc?.function?.name;
    if (name !== "user_ask" && name !== "secret_request" && name !== "secret_delete") return null;
    const args = parseToolArgs(tc);
    if (!args) return null;
    const secret = name === "secret_request";
    const meta = tc.ask && typeof tc.ask === "object" ? tc.ask : {};
    const question = String(meta.question || (secret ? args.name : args.question) || "").trim();
    if (!question) return null;
    const options =
        Array.isArray(meta.options) && meta.options.length
            ? meta.options.map(String)
            : secret
              ? []
              : Array.isArray(args.options)
                ? args.options.map(String)
                : [];
    const msg = {
        role: "ask",
        askId: typeof meta.askId === "string" ? meta.askId : null,
        question,
        preamble: typeof meta.preamble === "string" ? meta.preamble.trim() : "",
        options,
        expiresAt: typeof meta.expiresAt === "string" ? meta.expiresAt : null,
        secret: secret ? String(args.name || "") : null,
        confirm: meta.confirm === true,
        answer: null,
        resolved: result != null,
        ...(at ? { at } : {}),
    };
    if (result) {
        if (result.saved === true) msg.answer = { secretSaved: true };
        else if (typeof result.text === "string" && result.text) msg.answer = { text: result.text };
        else if (msg.confirm && result.ok === true && options.length) msg.answer = { choiceIndex: 0 };
        else if (msg.confirm && result.cancelled === true && options.length > 1) msg.answer = { choiceIndex: 1 };
        else if (result.error) msg.error = String(result.error);
    }
    return msg;
}

function toolResultMapOf(messages) {
    const results = new Map();
    for (const m of messages || []) {
        if (m?.role !== "tool" || !m.tool_call_id) continue;
        let parsed;
        try {
            parsed = JSON.parse(m.content);
        } catch {
            parsed = { text: String(m.content ?? "") };
        }
        results.set(m.tool_call_id, parsed);
    }
    return results;
}

function pushUserItems(items, m) {
    if (Array.isArray(m.content)) return; // 비전 도구의 스크린샷 관찰 에코
    const text = stripAttachedFiles(String(m.content ?? ""));
    if (isInternalHintText(text.trim()) || isScheduledTurnText(text) || text.startsWith(PENDING_USER_PREFIX)) return;
    items.push({ kind: "user", text });
    for (const q of m.queued || []) {
        const qt = stripAttachedFiles(String(q?.text ?? ""));
        if (qt.trim()) items.push({ kind: "user", text: qt });
    }
}

function pushAssistantItems(items, m, results) {
    const calls = [];
    for (const tc of m.tool_calls || []) {
        const name = tc?.function?.name;
        if (!name) continue;
        const args = parseToolArgs(tc) || {};
        if (name === "user_say") {
            const text = String(args.text ?? "").trim();
            if (text && !isSilentMarkedText(text)) items.push({ kind: "say", text });
            continue;
        }
        if (name === "user_ask" || name === "secret_request") {
            const question = String(args.question || args.name || "").trim();
            if (question) items.push({ kind: "ask", name, question, secret: name === "secret_request" });
            continue;
        }
        calls.push({ name, args: parseToolArgs(tc), result: results.get(tc.id) ?? null });
    }
    const text = String(m.content ?? "").trim();
    if (!calls.length && !text) return;
    items.push({ kind: "assistant", text: text || "", calls });
}

export function getTurnDetail(id, index, { raw: rawMode = false } = {}) {
    if (!isValidId(id)) return null;
    let raw;
    try {
        raw = loadFullChatHistory(id);
    } catch {
        return null;
    }
    let source;
    if (rawMode) {
        source = raw[Number(index)];
        if (!source) return null;
    } else {
        const display = toDisplayTurns(raw);
        const turn = display[Number(index)];
        if (!turn) return null;
        source = raw.find((t) => (turn.id ? t.id === turn.id : t.at === turn.at)) || turn;
    }
    const results = toolResultMapOf(source.messages);
    const items = [];
    for (const m of source.messages || []) {
        if (m?.role === "user") pushUserItems(items, m);
        else if (m?.role === "assistant") pushAssistantItems(items, m, results);
    }
    return { at: source.at || null, status: source.status || null, stats: source.stats || null, verification: source.verification || null, items };
}

export function toDisplayTurns(rawTurns) {
    const turns = [];
    const absorbedIds = new Set();
    for (const turn of rawTurns || []) {
        if (isStandalonePendingTurn(turn)) continue;
        for (const id of userMessageIdsOf(turn?.messages)) absorbedIds.add(id);
    }
    const legacyQueuedSeen = new Set();
    for (const turn of rawTurns || []) {
        if (isStandalonePendingTurn(turn) && turn.messages[0]?.id) continue;
        if (isDuplicateOfQueued(turn, absorbedIds, legacyQueuedSeen)) continue;
        const toolResults = toolResultsOf(turn?.messages);
        const saySeen = new Set();
        const messages = sortDisplayMessages(
            (turn?.messages || []).flatMap((m) => displayMessage(m, legacyQueuedSeen, toolResults, saySeen)),
            turn?.at,
        );
        if (messages.some((m) => m.role === "user" || m.role === "assistant" || m.role === "ask" || m.role === "notice")) {
            const attachments = turn.attachments?.length ? turn.attachments : deliveredAttachmentsFromMessages(turn?.messages);
            turns.push({ ...turn, messages, ...(attachments.length ? { attachments } : {}) });
        }
    }
    collapseDuplicateUserMessages(turns);
    return turns;
}

const USER_DUP_WINDOW_MS = 120_000;

function collapseDuplicateUserMessages(turns) {
    let lastKey = null;
    let lastAt = 0;
    for (const turn of turns) {
        const kept = [];
        for (const m of turn.messages) {
            if (m?.role !== "user") {
                kept.push(m);
                lastKey = null;
                continue;
            }
            const norm = String(m.content || "").replace(/\s+/g, "");
            const key = norm ? `${norm}\u0000${JSON.stringify(m.replyTo || null)}` : "";
            const at = Date.parse(m.at || turn.at || "") || 0;
            if (key && key === lastKey && Math.abs(at - lastAt) <= USER_DUP_WINDOW_MS) continue;
            kept.push(m);
            lastKey = key || null;
            lastAt = at;
        }
        turn.messages = kept;
    }
    for (let i = turns.length - 1; i >= 0; i -= 1) {
        const ms = turns[i].messages;
        if (!ms.some((m) => m.role === "user" || m.role === "assistant" || m.role === "ask" || m.role === "notice")) turns.splice(i, 1);
    }
}

function assistantBubbleParts(m, text) {
    const parts = splitMessageBubbles(text);
    return parts.map((part, i) => ({
        role: "assistant",
        content: part,
        ...withTime(m),
        ...(i < parts.length - 1 ? { hideTime: true } : {}),
    }));
}

function displayAssistant(m, toolResults, saySeen = new Set()) {
    if (Array.isArray(m.tool_calls) && m.tool_calls.length) {
        const out = [];
        const said = (tc) => {
            const args = parseToolArgs(tc);
            return String(args?.text || "").trim();
        };
        for (const tc of m.tool_calls) {
            if (tc?.function?.name === "user_say") {
                const saidText = said(tc);
                if (saidText && !isSilentMarkedText(saidText) && !saySeen.has(saidText)) {
                    out.push(...assistantBubbleParts(m, saidText));
                    saySeen.add(saidText);
                }
                continue;
            }
            const ask = askMessageFromToolCall(tc, toolResults?.get(tc.id), m.at);
            if (ask) {
                if (ask.preamble) out.push(...assistantBubbleParts(m, ask.preamble));
                out.push(ask);
            }
        }
        return out;
    }
    const text = String(m.content || "").trim();
    if (!text && !m.attachments?.length) return [];
    if (isSilentMarkedText(text)) return [];
    const parts = splitMessageBubbles(text);
    if (!parts.length) return m.attachments?.length ? [publicMessage(m)] : [];
    if (parts.length === 1) return [m.attachments ? publicMessage({ ...m, content: parts[0] }) : { ...m, content: parts[0] }];
    return parts.map((part, i) => {
        const copy = { ...m, content: part };
        if (i < parts.length - 1) {
            delete copy.attachments;
            copy.hideTime = true;
        }
        return copy.attachments ? publicMessage(copy) : copy;
    });
}

function sortDisplayMessages(messages, fallbackAt) {
    const timeOf = (m) => {
        const raw = m?.at ?? fallbackAt;
        const n = typeof raw === "number" ? raw : Date.parse(String(raw || ""));
        return Number.isFinite(n) ? n : NaN;
    };
    return messages
        .map((m, i) => ({ m, i, at: timeOf(m) }))
        .sort((a, b) => {
            if (Number.isFinite(a.at) && Number.isFinite(b.at) && a.at !== b.at) return a.at - b.at;
            return a.i - b.i;
        })
        .map((entry) => entry.m);
}

function displayQueuedMessages(m) {
    return m.queued
        .filter((item) => String(item?.text || "").trim() || item?.attachments?.length)
        .map((item) =>
            publicMessage({
                role: "user",
                ...(item.id ? { id: item.id } : {}),
                content: String(item.text || "").trim(),
                ...(item.at || m.at ? { at: item.at || m.at } : {}),
                ...(item.attachments?.length ? { attachments: item.attachments } : {}),
            }),
        );
}

function splitPendingUserMessage(m, content, legacyQueuedSeen) {
    const out = [];
    for (const part of content.slice(PENDING_USER_PREFIX.length).split("\n\n")) {
        const clean = stripAttachedFiles(part.trim());
        if (clean) legacyQueuedSeen.add(clean);
        if (clean || m.attachments?.length) {
            out.push(publicMessage({ role: "user", content: clean, ...withTime(m), ...(m.attachments ? { attachments: m.attachments } : {}) }));
        }
    }
    return out;
}

function displayUser(m, legacyQueuedSeen) {
    if (isScheduledTurnText(m.content)) return [];
    if (Array.isArray(m.queued)) return displayQueuedMessages(m);
    const content = stripAttachedFiles(m.content);
    if (isInternalHintText(content.trim())) return []; // 순수 내부 지시는 숨김
    if (content.startsWith(PENDING_USER_PREFIX)) return splitPendingUserMessage(m, content, legacyQueuedSeen);
    if (!content && !m.attachments?.length) return [];
    return [publicMessage({ ...m, content })];
}

function displayMessage(m, legacyQueuedSeen, toolResults, saySeen = new Set()) {
    if (m?.role === "user" && Array.isArray(m.content)) {
        if (!m.id) return [];
        return displayUser({ ...m, content: m.content.find((part) => part?.type === "text")?.text || "" }, legacyQueuedSeen);
    }
    if (m?.role === "tool") return [];
    if (m?.role === "assistant") return displayAssistant(m, toolResults, saySeen);
    if (m?.role === "user" && typeof m.content === "string") return displayUser(m, legacyQueuedSeen);
    return [m?.attachments ? publicMessage(m) : m];
}
