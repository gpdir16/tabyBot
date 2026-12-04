// 대화 인덱스: 에이전트당 하나의 스레드. 디스크는 user/session/<agent-uuid>/.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { readJsonFile, writeJsonAtomic } from "../atomic-file.js";
import { firstAgentId, getAgentByUuid, listAgents } from "../agents-store.js";
import { isGroupId, listGroups, parseMemberKey } from "../groups-store.js";
import { isAgentSessionAutomated, isAgentSessionRunning, pendingAgentMessages, findPendingAgentMessage } from "../agent/session.js";
import { loadManifest } from "../agent/history/files.js";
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
    stripAttachedFiles,
    userMessageIdsOf,
} from "../agent/history/messages.js";
import { isInternalHintText, isSilentMarkedText, deliveredAttachmentsFromMessages } from "../agent/history/messages.js";

// ── 대화 인덱스: 에이전트당 하나의 스레드. 디스크는 user/session/<agent-uuid>/. ──

function manifestPath(id) {
    const dir = conversationDir(id);
    return dir ? path.join(dir, "manifest.json") : null;
}

// 화면에서 여는 대화: 에이전트 스레드나 그룹 방. 그룹 안의 에이전트 세션은 내부용이라 열지 않는다.
function isValidId(id) {
    return Boolean(conversationDir(id)) && !parseMemberKey(id);
}

// 에이전트 하나의 스레드인가(예약 작업 결과처럼 에이전트가 혼자 올리는 곳).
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
    const manifest = readJsonFile(mPath);
    if (!manifest?.activeSessionId) return null;
    const createdAt = statTime(mPath, "birthtimeMs") || statTime(mPath);
    // 목록 정렬은 실제 발화 시각(lastActivityAt)이 정본이다. mtime은
    // 압축·백필 같은 내부 쓰기에도 갱신돼 최신 순서를 깨뜨린다.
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
    // preview가 없거나 빈 문자열이면 히스토리에서 마지막 발화를 채운다.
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
            writeJsonAtomic(mPath, manifest);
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
        // 클라이언트가 SSE 재접속 사이에 놓친 turn_done을 정합한다.
        running: isAgentSessionRunning(id),
        // 자동 실행(예약·능동 체크인)은 답이 나오기 전까지 목록 순서를 건드리지 않는다.
        runningAutomated: isAgentSessionAutomated(id) || undefined,
        // 사용자가 아직 읽지 않은 에이전트 발화 수(사이드바 배지).
        unread: Number(manifest.unread) > 0 ? Number(manifest.unread) : 0,
    };
}

// 대화를 읽음 처리한다. 상태가 실제로 바뀌었으면 true.
export function markConversationRead(id) {
    if (!isValidId(id)) return false;
    return markChatRead(id);
}

// 화면에서 여는 대화의 id: 에이전트 스레드와 그룹 방.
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

// 기록 폴더가 있는 대화인가. 그룹 안의 에이전트 세션처럼 화면에서 열지 않는 대화도 포함한다.
export function hasConversation(id) {
    return Boolean(conversationDir(id) && readMeta(id));
}

export function getConversationMeta(id) {
    if (!isValidId(id)) return null;
    return readMeta(id);
}

export function getConversationDetail(id) {
    const meta = getConversationMeta(id);
    if (!meta) return null;
    let turns = [];
    try {
        turns = loadFullChatHistory(id);
    } catch {
        turns = [];
    }
    return { ...meta, turns: toDisplayTurns(turns), pendingMessages: pendingMessagesOf(id) };
}

/* ── 구간 읽기: 최근 대화만 화면에 보낸다. ───────────────────
   긴 대화의 전체 기록은 파일 수십 MB, 전송 수 MB다. 휴대폰·느린 회선에서는
   최근 몇십 턴만 있으면 첫 화면이 뜨고, 위로 올릴 때 이전 구간을 더 받는다.
   세션 파일은 최신부터 읽고, 필요한 만큼만 파싱한다(예전 세션 전체를 읽지 않음). */

// 세션 파일 하나를 읽어 둔다. 보관된 세션은 자주 안 바뀌므로 재파싱을 피한다.
// 너무 큰 파일은 메모리를 잡아두지 않는다(그런 파일은 최근 화면에 쓰이지 않는다).
const SESSION_TURNS_CACHE_MAX_BYTES = 16 * 1024 * 1024;
const SESSION_TURNS_CACHE_MAX_FILE = 8 * 1024 * 1024;
const SESSION_TURNS_CACHE_MAX_FILES = 4;
// 최신 화면을 만들 때 변환할 꼬리 턴 수. 40턴을 채우고도 남을 여유다.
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

// 세션 파일을 최신순으로. 활성 세션이 가장 최근이고, 그다음은 시작 시각 역순이다.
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

// 압축으로 세션 꼬리가 다음 세션 앞에 복사된다. 같은 턴을 두 번 세지 않게
// 본문 전체를 JSON으로 비교하지 않고, 턴을 식별할 수 있는 짧은 키만 쓴다.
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

// before: 더 최신 쪽에서 건너뛸 화면용 턴 수. 0이면 가장 최근 구간이다.
// newer: 돌려준 구간보다 최신인 턴 수(클라이언트가 위아래 방향을 판단한다).
// hasOlder: 이 구간보다 오래된 턴이 더 있는가.
export function getConversationWindow(id, { limit = 40, before = 0, around = null } = {}) {
    if (!isValidId(id)) return null;
    const meta = getConversationMeta(id);
    if (!meta) return null;
    const size = Math.min(100, Math.max(1, Math.floor(Number(limit) || 40)));
    const skip = Math.max(0, Math.floor(Number(before) || 0));
    const need = skip + size;

    const sessions = sessionFilesNewestFirst(id);
    let raw = [];
    let display = [];
    let tailLength = 0;
    let used = 0;

    // 검색 점프: 절대 인덱스 주변만 돌려준다. 전체를 한 번 변환해야 위치를 알 수 있지만
    // 전송은 40턴뿐이라 느린 회선에서 전체 기록(수 MB)을 받지 않는다.
    const aroundIndex = around == null || around === "" ? null : Math.max(0, Math.floor(Number(around) || 0));
    if (aroundIndex != null) {
        if (sessions.length) {
            for (const session of sessions) {
                raw = prependUnique(readSessionTurns(session.absolutePath), raw);
                used += 1;
            }
        } else {
            try {
                raw = loadChatHistory(id);
            } catch {
                raw = [];
            }
        }
        display = toDisplayTurns(raw);
        tailLength = raw.length;
    }

    // 최신 화면은 기록의 꼬리만 변환한다. 4680턴 전체를 매번 toDisplayTurns로 훑으면
    // 서버 CPU가 낭비되고, 화면에는 어차피 최근 40턴만 쓴다.
    const latestDisplay = (list) => {
        let amount = Math.min(list.length, LATEST_TAIL_RAW);
        for (;;) {
            const slice = list.slice(list.length - amount);
            const out = toDisplayTurns(slice);
            if (out.length >= size || amount >= list.length) return { display: out, tailLength: amount };
            amount = Math.min(list.length, amount * 4);
        }
    };

    if (aroundIndex == null) {
        if (sessions.length) {
            for (const session of sessions) {
                raw = prependUnique(readSessionTurns(session.absolutePath), raw);
                used += 1;
                if (skip === 0) {
                    const tail = latestDisplay(raw);
                    display = tail.display;
                    tailLength = tail.tailLength;
                } else {
                    // 예전 구간은 화면용 턴 수를 세야 하므로 읽은 범위를 모두 변환한다.
                    display = toDisplayTurns(raw);
                    tailLength = raw.length;
                }
                if (display.length >= need) break;
            }
        } else {
            // 매니페스트가 없거나 깨진 예전 기록: 활성 세션만 읽는다.
            try {
                raw = loadChatHistory(id);
            } catch {
                raw = [];
            }
            if (skip === 0) {
                const tail = latestDisplay(raw);
                display = tail.display;
                tailLength = tail.tailLength;
            } else {
                display = toDisplayTurns(raw);
                tailLength = raw.length;
            }
        }
    }

    const available = display.length;
    let start;
    let end;
    if (aroundIndex != null) {
        // 대상이 창의 뒤쪽에 오도록 앞쪽에 문맥을 둔다.
        start = Math.max(0, Math.min(aroundIndex - Math.floor(size * 0.75), available - size));
        end = Math.min(available, start + size);
    } else {
        end = Math.max(0, available - skip);
        start = Math.max(0, end - size);
    }
    const turns = display.slice(start, end);
    const hasOlder = aroundIndex != null ? start > 0 : start > 0 || used < sessions.length || (skip === 0 && tailLength < raw.length);
    const pending = pendingMessagesOf(id);

    // 세션 파일의 mtime/size와 응답 구간, 실행 상태, 대기 메시지를 묶어 ETag를 만든다.
    // 바뀐 게 없으면 본문 없이 304만 보내 느린 회선에서 왕복 비용을 줄인다.
    const manifestFile = path.join(conversationDir(id), "manifest.json");
    let manifestStat = null;
    try {
        const st = fs.statSync(manifestFile);
        manifestStat = [st.mtimeMs, st.size];
    } catch {
        manifestStat = null;
    }
    const fingerprint = JSON.stringify({
        id,
        limit: size,
        before: skip,
        around: aroundIndex,
        used,
        sessions: sessions.slice(0, used).map((s) => {
            try {
                const st = fs.statSync(s.absolutePath);
                return [s.id, st.mtimeMs, st.size];
            } catch {
                return [s.id, 0, 0];
            }
        }),
        manifest: manifestStat,
        running: meta.running,
        runningAutomated: meta.runningAutomated,
        unread: meta.unread,
        updatedAt: meta.updatedAt,
        pending: pending.map((p) => [p.id, p.delivered, p.text, p.at]),
    });
    const etag = crypto.createHash("sha1").update(fingerprint).digest("base64url").slice(0, 20);

    return {
        ...meta,
        turns,
        pendingMessages: pending,
        newer: aroundIndex != null ? available - end : skip,
        hasOlder,
        ...(aroundIndex != null ? { turnStart: start } : {}),
        etag,
    };
}

// 활동 창: 화면에 보이는 턴(toDisplayTurns)이 아니라 저장된 모든 턴을 센다.
// 자동 점검·예약 작업처럼 화면 말풍선이 없는 턴도 활동 기록에는 남아야 한다.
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

// 활동 창의 턴 목록. turnStart는 전체 원본 턴 배열에서 이 구간의 첫 인덱스다.
// 목록은 요약만 보내고, 상세는 getTurnDetail(id, index, { raw: true })로 받는다.
export function getActivityWindow(id, { limit = 40, before = 0 } = {}) {
    if (!isValidId(id)) return null;
    const meta = getConversationMeta(id);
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

// 아직 모델에 전달되지 않은 사용자 메시지. 저장된 대기 턴과 실행 중 세션의 대기열을 합친다.
// delivered=true면 이미 모델 입력에 들어갔고, 체크포인트만 기다리는 중이다.
function pendingMessagesOf(id) {
    // 그룹 방은 메시지를 방 기록에 바로 넣고 멤버 세션으로 끼워 넣는다. 대기 턴 개념이 없다.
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
    // 저장 전에 대기열에만 들어간 메시지(아주 짧은 구간).
    for (const message of queued.values()) out.push(publicPendingMessage(message, message.delivered));
    return out;
}

function publicPendingMessage(message, delivered) {
    const publicAttachments = publicMessage({ attachments: message.attachments })?.attachments || [];
    return {
        id: message.id,
        text: String(message.text ?? message.content ?? ""),
        attachments: publicAttachments,
        at: message.at || null,
        delivered: delivered === true,
    };
}

// 메시지 전문 검색: 모든 에이전트의 전체 세션(아카이브 포함)에서 표시용 발화 텍스트를 찾는다.
// 반환 인덱스는 toDisplayTurns 기준: 클라이언트는 같은 순서로 턴을 받으므로
// turnIndex/messageIndex로 곧장 그 행을 찾을 수 있다.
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

// ── 저장된 대화 기록(턴)을 화면에 보여 줄 모양으로 바꾼다. ──

// 도구 결과 프레임, 내부 지시문, 침묵 답변, 예약 실행 표식은 숨기고
// 작업 중에 합쳐 넣은 사용자 메시지는 일반 발화로 풀어 준다.

// 파일 경로 같은 서버 내부 정보를 뺀다.
function publicMessage(message) {
    if (!message?.attachments) return message;
    return {
        ...message,
        attachments: message.attachments.map(({ filePath, ...rest }) => rest),
    };
}

const withTime = (m) => (m.at ? { at: m.at } : {});

// 실행 턴에 이미 합쳐진 메시지의 대기 턴이 남아 있으면 화면에 두 번 보인다. id로 가려낸다.
// id가 없는 예전 기록만 본문으로 비교한다(예전 방식으로 합쳐 넣은 발화와 같은 본문일 때).
function isDuplicateOfQueued(turn, absorbedIds, legacyQueuedSeen) {
    if (!isStandalonePendingTurn(turn)) return false;
    const message = turn.messages[0];
    if (message.id) return absorbedIds.has(message.id);
    return typeof message.content === "string" && legacyQueuedSeen.has(stripAttachedFiles(message.content).trim());
}

// 턴 안의 도구 결과를 호출 id로 찾는다. 질문 카드의 답·만료 상태를 되살리는 데 쓴다.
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

// 저장된 user_ask·secret_request 호출을 질문 카드 메시지로 바꾼다.
// answer/error/resolved는 뒤따르는 도구 결과에서 나온다. 결과가 아직 없으면 답을 기다리는 카드다.
function askMessageFromToolCall(tc, result, at) {
    const name = tc?.function?.name;
    // user_ask: 모델이 묻는 질문, secret_request: 시크릿 입력, secret_delete: 삭제 확인(시스템이 묻는다).
    if (name !== "user_ask" && name !== "secret_request" && name !== "secret_delete") return null;
    const args = parseToolArgs(tc);
    if (!args) return null;
    const secret = name === "secret_request";
    const meta = tc.ask && typeof tc.ask === "object" ? tc.ask : {};
    // 도구 호출 인자에는 모델이 쓴 원문이, ask 메타에는 설명을 분리한 질문이 들어 있다.
    // 화면 카드는 짧은 질문(meta.question)을 쓰고, 분리된 설명은 앞선 발화로 낸다.
    const question = String(meta.question || (secret ? args.name : args.question) || "").trim();
    if (!question) return null;
    // 선택지는 시스템이 만든 것이 우선이다(삭제 확인처럼 인자에 없는 경우).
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
        // 확인 질문(삭제 승인/거절)은 결과가 선택지로만 돌아온다.
        else if (msg.confirm && result.ok === true && options.length) msg.answer = { choiceIndex: 0 };
        else if (msg.confirm && result.cancelled === true && options.length > 1) msg.answer = { choiceIndex: 1 };
        else if (result.error) msg.error = String(result.error);
    }
    return msg;
}

// ── 턴 상세 (활동 창의 턴 상세 창용) ────────────────────────
// 화면용 턴 목록의 index로 원본 턴을 찾아, 모델이 오간 전체를 사용자 친화적 항목으로 재구성한다.
// raw JSON은 그대로 보내지 않는다: 도구 호출은 {name, args}로, 결과는 짝지어 붙인다.

// role:"tool" 결과를 tool_call_id로 모아 둔다.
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

// 사용자 메시지를 화면용 항목으로. 내부 지시·예약 턴 본문·비전 에코는 건너뛴다.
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

// assistant 메시지의 도구 호출을 화면용 항목으로 바꾼다. user_say는 발화로, 질문은 ask 항목으로 분리한다.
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
        // 활동 창은 원본 턴 인덱스를 쓴다. 화면용 턴으로 거르면 자동 실행 턴이 사라진다.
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
    // 실행 턴(대기 턴이 아닌 턴)에 이미 들어 있는 사용자 메시지 id.
    const absorbedIds = new Set();
    for (const turn of rawTurns || []) {
        if (isStandalonePendingTurn(turn)) continue;
        for (const id of userMessageIdsOf(turn?.messages)) absorbedIds.add(id);
    }
    const legacyQueuedSeen = new Set();
    for (const turn of rawTurns || []) {
        // 아직 실행에 합쳐지지 않은 대기 턴(id가 있는 것)은 대화 상세의 pendingMessages가
        // 대기 줄로 표시한다. 여기서도 그리면 같은 메시지가 두 번 보인다.
        // id 없는 옛 기록은 아래 기존 경로로 표시한다(취소와 수정 대상이 아니다).
        if (isStandalonePendingTurn(turn) && turn.messages[0]?.id) continue;
        if (isDuplicateOfQueued(turn, absorbedIds, legacyQueuedSeen)) continue;
        // 실행 중 턴의 중간 발화(user_say)는 라이브 버블이 단독으로 표시한다.
        // 저장본에서도 버블을 만들면 라이브와 기록이 같은 말을 두 번 띄운다(근본: 단일 표시 출처).
        const liveTurn = turn?.status === "in_progress";
        const toolResults = toolResultsOf(turn?.messages);
        // 턴에서 모델이 가장 먼저 출력한 본문: user_say 없이도 중간 발화로 보여 준다(작업 시작 안내).
        // 같은 텍스트의 user_say가 뒤에 또 오면 중복이므로, 이 둘 중 먼저 것만 남기고 나중 것을 건너뛴다.
        const firstTextIdx = (turn?.messages || []).findIndex(
            (m) => m?.role === "assistant" && typeof m.content === "string" && m.content.trim() && !isSilentMarkedText(m.content),
        );
        const firstText = firstTextIdx >= 0 ? String(turn.messages[firstTextIdx].content || "").trim() : null;
        const saySeen = new Set([firstText].filter(Boolean));
        const messages = (turn?.messages || []).flatMap((m, mi) =>
            displayMessage(m, legacyQueuedSeen, toolResults, firstTextIdx, mi, saySeen, liveTurn),
        );
        if (messages.some((m) => m.role === "user" || m.role === "assistant" || m.role === "ask" || m.role === "notice")) {
            // 예전 기록이나 중단 후 이어 돌린 턴은 턴 첨부 목록이 비였거나 일부만 담겼다.
            // 도구 결과에 남은 첨부로 되살려 화면에 파일이 보이게 한다.
            const attachments = turn.attachments?.length ? turn.attachments : deliveredAttachmentsFromMessages(turn?.messages);
            turns.push({ ...turn, messages, ...(attachments.length ? { attachments } : {}) });
        }
    }
    collapseDuplicateUserMessages(turns);
    return turns;
}

// 같은 발화가 id를 달리 여러 번 저장된 경우(전송 경로 이중화로 원본과 줄바꿈만 다른 복사본이
// 생기는 등) 화면에서는 하나만 남긴다. id가 달라 기존 흡수 필터(isDuplicateOfQueued)가
// 못 걸러 내는 복사본이 대상이다. 판정은 공백·줄바꿈을 정규화한 본문이 같고 2분 안에 온 것.
// 사이에 답변 등 다른 발화가 끼면 의도한 반복 발화이므로 묶지 않는다.
const USER_DUP_WINDOW_MS = 120_000;

function collapseDuplicateUserMessages(turns) {
    let lastText = null;
    let lastAt = 0;
    for (const turn of turns) {
        const kept = [];
        for (const m of turn.messages) {
            if (m?.role !== "user") {
                kept.push(m);
                lastText = null; // 답변이 끼면 새 발화다
                continue;
            }
            const norm = String(m.content || "").replace(/\s+/g, ""); // 줄바꿈을 공백 없이 지운 복사본도 같은 발화다
            const at = Date.parse(m.at || turn.at || "") || 0;
            if (norm && norm === lastText && Math.abs(at - lastAt) <= USER_DUP_WINDOW_MS) continue;
            kept.push(m);
            lastText = norm || null;
            lastAt = at;
        }
        turn.messages = kept;
    }
    // 묶음으로 빈 턴이 된 것은 화면에서 뺀다.
    for (let i = turns.length - 1; i >= 0; i -= 1) {
        const ms = turns[i].messages;
        if (!ms.some((m) => m.role === "user" || m.role === "assistant" || m.role === "ask" || m.role === "notice")) turns.splice(i, 1);
    }
}

// assistant 메시지 → 화면용 메시지 목록(보이지 않으면 빈 배열).
// surfaceContent: 이 턴에서 모델이 가장 먼저 출력한 본문이다. user_say가 없어도 중간 발화 버블로 보여 준다.
// saySeen: 이미 화면에 올라간 같은 텍스트(첫 본문 등) — user_say가 같은 말을 또 하면 건너뛴다.
// liveTurn: 실행 중인 턴. 중간 발화(user_say·승격된 첫 본문)는 라이브 버블이 표시하므로 저장본에서는 뺀다.
function displayAssistant(m, toolResults, surfaceContent = false, saySeen = new Set(), liveTurn = false) {
    if (Array.isArray(m.tool_calls) && m.tool_calls.length) {
        // 툴 호출이 딸린 메시지의 본문은 원래 내부 메모다. 다만 턴의 첫 본문은 작업 시작 안내이므로
        // user_say 호출이 없어도 중간 발화 버블로 남긴다(사용자 지시: 가장 먼저 출력한 답변은 중간 발화로 취급).
        // 질문 카드는 도구 호출 순서 그대로 끼워 넣어 발화와 시간 순서가 섞이지 않게 한다.
        const out = [];
        const text = String(m.content || "").trim();
        const said = (tc) => {
            const args = parseToolArgs(tc);
            return String(args?.text || "").trim();
        };
        const hasSay = m.tool_calls.some((tc) => tc?.function?.name === "user_say" && said(tc) && !isSilentMarkedText(said(tc)));
        if (surfaceContent && text && !isSilentMarkedText(text) && !hasSay && !liveTurn) {
            out.push({ role: "assistant", content: text, ...withTime(m) });
            saySeen.add(text);
        }
        for (const tc of m.tool_calls) {
            if (tc?.function?.name === "user_say") {
                if (liveTurn) continue; // 라이브 버블(intermediate)이 표시 중인 중간 발화다
                const saidText = said(tc);
                if (saidText && !isSilentMarkedText(saidText) && !saySeen.has(saidText)) {
                    out.push({ role: "assistant", content: saidText, ...withTime(m) });
                    saySeen.add(saidText);
                }
                continue;
            }
            const ask = askMessageFromToolCall(tc, toolResults?.get(tc.id), m.at);
            if (ask) {
                if (ask.preamble) out.push({ role: "assistant", content: ask.preamble, ...withTime(m) });
                out.push(ask);
            }
        }
        return out;
    }
    const text = String(m.content || "").trim();
    if (!text && !m.attachments?.length) return [];
    // 침묵 마커는 그 메시지 하나만 숨긴다. 이미 보낸 중간 발화까지 소급 회수하지 않는다.
    if (isSilentMarkedText(text)) return [];
    return [m.attachments ? publicMessage(m) : m];
}

// 작업 중에 합쳐 넣은 메시지 묶음을 메시지별 버블로 푼다. 저장된 메타가 정본이라
// 빈 줄이 든 메시지도 쪼개지지 않고, 메시지마다 제 id·시각·첨부를 갖는다.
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

// 메타가 없는 예전 기록: 머리말 뒤에 빈 줄로 이어 붙은 본문을 일반 사용자 메시지로 분해한다.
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

// user 메시지 → 화면용 메시지 목록.
function displayUser(m, legacyQueuedSeen) {
    if (isScheduledTurnText(m.content)) return [];
    if (Array.isArray(m.queued)) return displayQueuedMessages(m);
    const content = stripAttachedFiles(m.content);
    if (isInternalHintText(content.trim())) return []; // 순수 내부 지시는 숨김
    if (content.startsWith(PENDING_USER_PREFIX)) return splitPendingUserMessage(m, content, legacyQueuedSeen);
    if (!content && !m.attachments?.length) return [];
    return [publicMessage({ ...m, content })];
}

function displayMessage(m, legacyQueuedSeen, toolResults, firstTextIdx = -1, mi = -1, saySeen = new Set(), liveTurn = false) {
    if (m?.role === "user" && Array.isArray(m.content)) {
        // 비전 도구의 스크린샷 결과는 user role + 배열 본문으로 주입된다.
        // 사용자 발화가 아닌 내부 도구 에코이므로 버블로 만들지 않는다.
        if (!m.id) return [];
        // id가 있으면 사용자가 보낸 메시지다(이미지 파트가 붙은 채 저장된 경우). 글 부분만 보인다.
        return displayUser({ ...m, content: m.content.find((part) => part?.type === "text")?.text || "" }, legacyQueuedSeen);
    }
    // 도구 결과 프레임은 라이브 카드로만 보여준다. 발화 텍스트는 메신저 기록으로 남긴다.
    if (m?.role === "tool") return [];
    if (m?.role === "assistant") return displayAssistant(m, toolResults, mi === firstTextIdx, saySeen, liveTurn);
    if (m?.role === "user" && typeof m.content === "string") return displayUser(m, legacyQueuedSeen);
    return [m?.attachments ? publicMessage(m) : m];
}

// ── 턴 상세 (활동 창의 턴 상세 창용) ────────────────────────
