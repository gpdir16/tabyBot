/* tabyBot 웹 클라이언트: SSE 이벤트 반영(라이브 상태)과 턴 정본 동기화. */
((T) => {
    "use strict";

    T.stateCtx ??= {};
    const C = T.stateCtx;

    /* ── SSE 이벤트 반영(mutator) ──────────────────────────── */
    function freshLive(automated) {
        return {
            phase: "generating",
            detail: "",
            elapsedMs: null,
            text: "",
            tools: [],
            progress: [],
            asks: [],
            intermediate: [],
            automated,
            speaker: null,
            origin: "",
            seq: 0,
            startedAt: Date.now(), // 이보다 먼저 보낸 요청의 "실행 중 아님" 응답으로는 지우지 않는다
        };
    }

    function touchMeta(c, id) {
        c.meta = Object.assign({}, c.meta, { id, updatedAt: new Date().toISOString() });
    }

    function ensureLive(id, automated = false) {
        const c = C.conv(id);
        if (c.live?.finished) c.live = null;
        if (!c.live) {
            c.live = freshLive(automated);
            if (!automated) touchMeta(c, id);
            C.emit("live", { id });
        }
        return c;
    }

    function isSilentMarkedText(t) {
        const s = typeof t === "string" ? t.trim() : "";
        return s.startsWith("__SILENT__") || s.endsWith("__SILENT__");
    }

    function applySpeaker(id, speaker, automated = false) {
        if (!speaker) return;
        const c = C.conv(id);
        if (c.live?.speaker && c.live.speaker !== speaker) c.live = freshLive(automated);
        ensureLive(id, automated).live.speaker = speaker;
    }

    function applyStatus(id, phase, detail, elapsedMs, automated = false) {
        const c = ensureLive(id, automated);
        if (phase) c.live.phase = phase;
        c.live.detail = detail || "";
        c.live.elapsedMs = elapsedMs != null ? elapsedMs : c.live.elapsedMs;
        C.emit("status", { id });
    }

    const liveResyncs = new Map();

    function requestLiveResync(id) {
        if (liveResyncs.has(id)) return;
        liveResyncs.set(id, true);
        void refreshTurnsQuietly(id).finally(() => liveResyncs.delete(id));
    }

    function applyDelta(id, offset, text, automated = false) {
        const c = ensureLive(id, automated);
        if (offset === 0) c.live.text = text || "";
        else if (offset === c.live.text.length) c.live.text += text || "";
        else {
            requestLiveResync(id);
            C.emit("delta", { id });
            return false;
        }
        C.emit("delta", { id });
        return true;
    }

    function applyLiveSeq(id, seq) {
        const n = Number(seq) || 0;
        if (!n) return;
        const live = C.conv(id)?.live;
        if (live && n > (live.seq || 0)) live.seq = n;
    }

    function applySay(id, text) {
        const s = String(text || "");
        if (!s.trim() || isSilentMarkedText(s)) return;
        const c = ensureLive(id);
        if (!c.live.intermediate.includes(s) && !runningTurnTexts(c.turns).has(s.trim())) c.live.intermediate.push(s);
        if (c.live.automated) touchMeta(c, id);
        C.emit("status", { id });
    }

    function applyTool(id, name, argsSummary) {
        const c = ensureLive(id);
        c.live.tools.push({ name: name || "", argsSummary: argsSummary || "" });
        C.emit("tool", { id });
    }

    function applyToolProgress(id, msg) {
        const c = ensureLive(id, Boolean(msg.automated));
        const toolCallId = String(msg.toolCallId || "");
        if (!toolCallId) return;
        const phase = msg.phase === "end" ? "end" : "start";
        const existing = c.live.tools.find((x) => x.toolCallId === toolCallId);
        if (existing) {
            existing.phase = phase;
            if (msg.name) existing.name = String(msg.name);
        } else {
            c.live.tools.push({ toolCallId, name: String(msg.name || ""), phase });
        }
        C.emit("tool_progress", { id, toolCallId, phase });
    }

    function applyProgress(id, steps) {
        const c = ensureLive(id);
        c.live.progress = Array.isArray(steps) ? steps : [];
        C.emit("progress", { id });
    }

    function applyAsk(id, a) {
        const c = ensureLive(id);
        if (c.live.asks.some((x) => x.askId === a.askId)) return;
        c.live.asks.push({
            askId: a.askId,
            question: a.question || "",
            options: Array.isArray(a.options) ? a.options : [],
            expiresAt: a.expiresAt || null,
            secret: a.secret || null, // 시크릿 입력 요청이면 이름. 값은 상태에 남기지 않는다
            confirm: a.confirm === true, // 확인 질문이면 선택지만(자유 입력 없음)
            answer: null, // 사용자가 선택한 답변({choiceIndex}|{text})
            resolved: false,
        });
        C.emit("ask", { id, askId: a.askId });
    }

    function applyAskResolved(id, askId, answer) {
        const c = C.conv(id);
        const live = c.live;
        const rawAnswer = typeof answer === "object" && answer !== null ? answer.text : answer;
        const error =
            rawAnswer === "__TIMEOUT__"
                ? "timeout"
                : typeof rawAnswer === "string" && rawAnswer.startsWith("__CANCELLED__:")
                  ? rawAnswer.slice("__CANCELLED__:".length)
                  : null;
        const normalizedAnswer = typeof answer === "object" && answer !== null ? answer : answer != null ? { text: String(answer) } : null;
        if (!T.chatCtx.askOverlay) T.chatCtx.askOverlay = new Map();
        T.chatCtx.askOverlay.set(askId, {
            resolved: true,
            ...(error ? { error } : normalizedAnswer ? { answer: normalizedAnswer } : {}),
        });
        const ask = live?.asks.find((a) => a.askId === askId);
        if (ask) {
            ask.resolved = true;
            if (!error && answer != null && ask.answer == null) {
                ask.answer = typeof answer === "object" ? answer : { text: String(answer) };
            }
        }
        C.emit("ask_resolved", { id, askId });
    }

    /* ── 턴 정본 동기화 ─────────────────────────────────────── */

    function normalizeTurn(turn) {
        return {
            at: turn.at,
            status: turn.status || null,
            stats: turn.stats || null,
            verification: turn.verification || null,
            attachments: turn.attachments || [],
            speaker: typeof turn.speaker === "string" ? turn.speaker : null,
            messages: (turn.messages || []).map((m) => {
                const isParts = Array.isArray(m.content);
                const textPart = isParts ? m.content.find((part) => part?.type === "text")?.text || "" : m.content;
                const out = {
                    role: m.role,
                    id: typeof m.id === "string" ? m.id : null,
                    content: T.util.displayUserText(textPart),
                    at: typeof m.at === "string" ? m.at : null,
                    isParts,
                    imageUrl: m.imageUrl || null,
                    attachments: m.attachments || null,
                    replyTo: m.replyTo && typeof m.replyTo === "object" ? m.replyTo : null,
                    hideTime: m.hideTime === true,
                };
                if (m.role === "ask") {
                    out.askId = typeof m.askId === "string" ? m.askId : null;
                    out.question = String(m.question || "");
                    out.options = Array.isArray(m.options) ? m.options : [];
                    out.expiresAt = typeof m.expiresAt === "string" ? m.expiresAt : null;
                    out.secret = m.secret || null;
                    out.confirm = m.confirm === true;
                    out.answer = m.answer || null;
                    out.resolved = m.resolved === true;
                    out.error = m.error || null;
                }
                return out;
            }),
        };
    }

    function runningTurnTexts(turns) {
        const texts = new Set();
        for (const turn of turns || []) {
            if (turn.status !== "in_progress") continue;
            for (const m of turn.messages || []) {
                if (m.role === "assistant") texts.add(String(m.content || "").trim());
            }
        }
        return texts;
    }

    function reconcilePending(c, incoming) {
        if (!c.pending.length) return false;
        const stored = new Set();
        for (const turn of incoming) {
            for (const m of turn.messages || []) {
                if (m.role === "user" && m.id) stored.add(m.id);
            }
        }
        const before = c.pending.length;
        c.pending = c.pending.filter((p) => !stored.has(p.id));
        return c.pending.length !== before;
    }

    function sameAttachments(a, b) {
        const x = Array.isArray(a) ? a : [];
        const y = Array.isArray(b) ? b : [];
        if (x.length !== y.length) return false;
        return x.every((att, i) => att?.id === y[i]?.id && att?.name === y[i]?.name);
    }

    function pendingItem(p) {
        return {
            id: p.id,
            text: String(p.text ?? ""),
            attachments: Array.isArray(p.attachments) ? p.attachments : [],
            replyTo: p.replyTo && typeof p.replyTo === "object" ? p.replyTo : null,
            at: p.at || null,
            sent: true,
            server: true,
            delivered: p.delivered === true,
        };
    }

    function sameReply(a, b) {
        return JSON.stringify(a || null) === JSON.stringify(b || null);
    }

    function samePending(cur, item) {
        return (
            cur.text === item.text &&
            cur.delivered === item.delivered &&
            sameAttachments(cur.attachments, item.attachments) &&
            sameReply(cur.replyTo, item.replyTo)
        );
    }

    function findOptimisticTwin(c, item) {
        if (!item.text) return null;
        const at = Date.parse(item.at || "");
        return (
            c.pending.find((p) => {
                if (p.server || p.id === item.id) return false;
                if (String(p.text || "") !== item.text) return false;
                if ((p.attachments?.length || 0) !== (item.attachments?.length || 0)) return false;
                if (!sameReply(p.replyTo || null, item.replyTo || null)) return false;
                const sentAt = Date.parse(p.at || "");
                return !Number.isFinite(at) || !Number.isFinite(sentAt) || Math.abs(at - sentAt) < 5000;
            }) || null
        );
    }

    function syncPending(c, pending, incoming) {
        const server = new Map((Array.isArray(pending) ? pending : []).filter((p) => p?.id).map((p) => [p.id, p]));
        const inHistory = new Set();
        for (const turn of incoming || []) {
            for (const m of turn.messages || []) {
                if (m.role === "user" && m.id) inHistory.add(m.id);
            }
        }
        let changed = false;
        const next = [];
        for (const p of server.values()) {
            const item = pendingItem(p);
            let cur = c.pending.find((x) => x.id === item.id);
            if (!cur) cur = findOptimisticTwin(c, item);
            if (!cur) {
                next.push(item);
                changed = true;
                continue;
            }
            if (cur.id !== item.id) {
                cur.id = item.id;
                changed = true;
            }
            if (!samePending(cur, item)) changed = true;
            Object.assign(cur, item);
            next.push(cur);
        }
        for (const p of c.pending) {
            if (server.has(p.id) || inHistory.has(p.id)) continue;
            if (p.server) continue;
            next.push(p);
        }
        if (next.length !== c.pending.length) changed = true;
        c.pending = next;
        return changed;
    }

    function applyPendingChanged(msg) {
        const c = C.conv(msg.conversationId);
        if (!c) return;
        const id = msg.id;
        if (msg.action === "cancel") {
            const i = c.pending.findIndex((p) => p.id === id);
            if (i > -1) c.pending.splice(i, 1);
        } else if (msg.action === "edit" && msg.message) {
            const cur = c.pending.find((p) => p.id === id);
            const item = pendingItem(msg.message);
            if (cur) Object.assign(cur, item);
            else c.pending.push(item);
        }
        C.emit("pending", { id: msg.conversationId, messageId: id });
    }

    function applyPendingDelivered(msg) {
        const c = C.conv(msg.conversationId);
        if (!c) return;
        const ids = new Set(Array.isArray(msg.ids) ? msg.ids : []);
        let changed = false;
        for (const p of c.pending) {
            if (!ids.has(p.id) || p.delivered) continue;
            p.delivered = true;
            changed = true;
        }
        if (changed) C.emit("pending", { id: msg.conversationId });
    }

    function applyLiveFields(live, snapshot) {
        if (!snapshot || typeof snapshot !== "object") return false;
        const origin = typeof snapshot.origin === "string" ? snapshot.origin : "";
        if (origin && live.origin && live.origin !== origin) {
            live.seq = 0;
            live.origin = origin;
        } else if (origin && !live.origin) {
            live.origin = origin;
        }
        const seq = Number(snapshot.seq) || 0;
        if (seq < (live.seq || 0)) return false;
        if (snapshot.phase) live.phase = snapshot.phase;
        live.detail = snapshot.detail || "";
        if (snapshot.elapsedMs != null) live.elapsedMs = snapshot.elapsedMs;
        live.text = typeof snapshot.text === "string" ? snapshot.text : live.text;
        if (Array.isArray(snapshot.tools)) live.tools = snapshot.tools.map((tool) => ({ ...tool }));
        if (Array.isArray(snapshot.progress)) {
            live.progress = snapshot.progress.map((step) => (step && typeof step === "object" ? { ...step } : step));
        }
        if (Array.isArray(snapshot.intermediate)) live.intermediate = [...snapshot.intermediate];
        live.automated = Boolean(snapshot.automated);
        if (snapshot.speaker) live.speaker = snapshot.speaker;
        live.seq = Math.max(live.seq || 0, seq);
        return true;
    }

    function settleLive(c, id, detail, _incoming, requestedAt) {
        if (detail.running === false) {
            if (!c.live || c.live.startedAt >= requestedAt) return false;
            c.live = null;
            C.emit("live", { id });
            return true;
        }
        if (detail.running === true) {
            if (!c.live || c.live.finished) {
                c.live = freshLive(Boolean(detail.runningAutomated));
                if (!c.live.automated) touchMeta(c, id);
                applyLiveFields(c.live, detail.live);
                C.emit("live", { id });
                C.emit("status", { id });
                return true;
            }
            if (applyLiveFields(c.live, detail.live)) {
                C.emit("status", { id });
                return true;
            }
            if (detail.live && (Number(detail.live.seq) || 0) < (c.live.seq || 0)) requestLiveResync(id);
        }
        return false;
    }

    /* ── 턴 정본 동기화(최근 구간) ─────────────────────────── */
    const WINDOW_LIMIT = 40;
    const MAX_WINDOW_TURNS = 80;
    const PREFETCH_MAX_PAGES = 24;
    const PREFETCH_START_MS = 1200;
    const PREFETCH_GAP_MS = 250;

    function turnKeyOf(turn) {
        const first = turn?.messages?.[0];
        return `${turn?.at || ""}|${(turn?.messages || []).length}|${first?.id || ""}`;
    }

    function mergeLatestTurns(existing, incoming) {
        if (!existing?.length) return { turns: incoming, replaced: false };
        if (!incoming?.length) return { turns: existing, replaced: false };
        const at = new Map();
        for (let i = 0; i < existing.length; i += 1) at.set(turnKeyOf(existing[i]), i);
        const overlap = incoming.find((turn) => at.has(turnKeyOf(turn)));
        if (!overlap) return { turns: incoming, replaced: true };
        return { turns: [...existing.slice(0, at.get(turnKeyOf(overlap))), ...incoming], replaced: false };
    }

    function prependOlderTurns(existing, older) {
        if (!older?.length) return existing;
        const seen = new Set(existing.map(turnKeyOf));
        const add = older.filter((turn) => !seen.has(turnKeyOf(turn)));
        return add.length ? [...add, ...existing] : existing;
    }

    function appendNewerTurns(existing, newer) {
        if (!newer?.length) return existing;
        const seen = new Set(existing.map(turnKeyOf));
        const add = newer.filter((turn) => !seen.has(turnKeyOf(turn)));
        return add.length ? [...existing, ...add] : existing;
    }

    /* ── 이전 구간 미리 받기 ─────────────────────────────── */
    const prefetchPages = new Map(); // before → { before, turns, hasOlder }
    const pageFetches = new Map(); // "conv:before" → 진행 중인 요청
    let prefetchId = null;
    let prefetchGen = "";
    let prefetchCursor = 0;
    let prefetchToken = 0;
    let prefetchTimer = 0;

    function pageKey(before) {
        return String(before);
    }

    function fetchOlderPage(id, before) {
        const key = `${id}:${before}`;
        const running = pageFetches.get(key);
        if (running) return running;
        const p = T.api
            .conversation(id, { limit: WINDOW_LIMIT, before })
            .then((res) => {
                if (res.notModified) return null;
                const data = res.data || {};
                return {
                    before: Number(data.newer) || before,
                    turns: (Array.isArray(data.turns) ? data.turns : []).map(normalizeTurn),
                    hasOlder: data.hasOlder === true,
                };
            })
            .finally(() => pageFetches.delete(key));
        pageFetches.set(key, p);
        return p;
    }

    function clearOlderPrefetch() {
        prefetchToken += 1;
        prefetchId = null;
        prefetchGen = "";
        prefetchCursor = 0;
        prefetchPages.clear();
        if (prefetchTimer) clearTimeout(prefetchTimer);
        prefetchTimer = 0;
    }

    function scheduleOlderPrefetch(token, delay) {
        if (prefetchTimer) clearTimeout(prefetchTimer);
        prefetchTimer = setTimeout(() => {
            prefetchTimer = 0;
            void fillOlderPrefetch(token);
        }, delay);
    }

    async function fillOlderPrefetch(token) {
        if (token !== prefetchToken) return;
        const id = prefetchId;
        if (!id || id !== C.state.currentId || C.state.offline) return;
        const c = C.conv(id);
        if (!c?.hasOlder || c.windowed === false) return;
        if (navigator.connection?.saveData) return;
        if (document.hidden) {
            scheduleOlderPrefetch(token, 4000);
            return;
        }
        if (c.live) {
            scheduleOlderPrefetch(token, 3000);
            return;
        }
        const before = prefetchCursor;
        if (!(before > 0)) return;
        let saved = false;
        try {
            let page = await T.turnPages?.get(id, prefetchGen, before);
            if (token !== prefetchToken) return;
            if (!page) {
                page = await fetchOlderPage(id, before);
                if (token !== prefetchToken) return;
                if (!page?.turns?.length) return;
                saved = await T.turnPages?.put(id, prefetchGen, page);
                if (token !== prefetchToken) return;
            }
            if (!page?.turns?.length) return;
            if (prefetchPages.size < PREFETCH_MAX_PAGES) prefetchPages.set(pageKey(page.before), page);
            prefetchCursor = page.before + page.turns.length;
            const canContinue = prefetchPages.size < PREFETCH_MAX_PAGES || saved === true || page.stored === true;
            if (page.hasOlder && canContinue) scheduleOlderPrefetch(token, PREFETCH_GAP_MS);
        } catch {
            // 다음 스크롤이나 잠시 뒤에 다시 시도한다.
            scheduleOlderPrefetch(token, 3000);
        }
    }

    function startOlderPrefetch(id, force = false) {
        if (!id || id !== C.state.currentId) return;
        const c = C.conv(id);
        if (!c?.hasOlder || c.windowed === false) return;
        if (!force && prefetchId === id && prefetchGen === c.latestKey && (prefetchPages.size || prefetchTimer)) return;
        clearOlderPrefetch();
        prefetchId = id;
        prefetchGen = c.latestKey;
        prefetchCursor = c.turnsNewer + c.turns.length;
        void T.turnPages?.cleanup(id, prefetchGen);
        const token = prefetchToken;
        scheduleOlderPrefetch(token, PREFETCH_START_MS);
    }

    function applyMeta(c, r) {
        if (!r || typeof r !== "object") return;
        const { turns: _turns, pendingMessages: _pending, newer: _newer, hasOlder: _hasOlder, ...meta } = r;
        if (meta?.id) C.upsertMeta(Object.assign({}, c.meta, meta));
        if (typeof r.running === "boolean") c.running = r.running;
    }

    function applyNewerWindow(c, id, r, etag, requestedAt, incoming) {
        const newest = incoming[incoming.length - 1];
        if (newest && c.latestKey) {
            const at = incoming.findIndex((turn) => turnKeyOf(turn) === c.latestKey);
            if (at >= 0) c.turnsNewer += incoming.length - 1 - at;
            else c.newerGap = true;
        }
        if (newest) c.latestKey = turnKeyOf(newest);
        let changed = false;
        if (syncPending(c, r?.pendingMessages, incoming)) changed = true;
        if (settleLive(c, id, r || {}, incoming, requestedAt)) changed = true;
        c.loaded = true;
        c.fetchedAt = Date.now();
        if (etag) c.etag = etag;
        if (c.hasOlder) startOlderPrefetch(id);
        if (changed) C.emit("pending", { id });
    }

    function applyLatest(id, r, etag, requestedAt) {
        const c = C.conv(id);
        applyMeta(c, r);
        const incoming = (Array.isArray(r?.turns) ? r.turns : []).map(normalizeTurn);

        if (c.turnsNewer > 0) {
            applyNewerWindow(c, id, r, etag, requestedAt, incoming);
            return false;
        }

        const merged = c.loaded ? mergeLatestTurns(c.turns, incoming) : { turns: incoming, replaced: false };
        let turns = merged.turns;
        c.windowReplaced = merged.replaced === true;
        if (c.windowReplaced) c.turnStart = 0;
        c.newerGap = false;
        if (incoming.length) c.latestKey = turnKeyOf(incoming[incoming.length - 1]);
        let droppedOldest = 0;
        if (T.chatCtx?.pinnedBottom && turns.length > MAX_WINDOW_TURNS) {
            droppedOldest = turns.length - MAX_WINDOW_TURNS;
            turns = turns.slice(-MAX_WINDOW_TURNS);
            if (typeof c.turnStart === "number") c.turnStart += droppedOldest;
        }
        const sig = JSON.stringify({ newer: 0, turns });
        let changed = !c.loaded || sig !== c.turnsSig;
        c.turns = turns;
        c.turnsSig = sig;
        c.loaded = true;
        c.windowed = true;
        c.turnsNewer = 0;
        c.hasOlder = droppedOldest > 0 || r?.hasOlder === true || (turns.length > incoming.length && c.hasOlder === true);
        c.fetchedAt = Date.now();
        if (etag) c.etag = etag;
        if (reconcilePending(c, incoming)) changed = true;
        if (syncPending(c, r?.pendingMessages, incoming)) changed = true;
        if (reconcilePending(c, incoming)) changed = true;
        if (settleLive(c, id, r || {}, incoming, requestedAt)) changed = true;
        if (c.hasOlder) startOlderPrefetch(id);
        return changed;
    }

    function applyOlder(id, r) {
        const c = C.conv(id);
        const older = (Array.isArray(r?.turns) ? r.turns : []).map(normalizeTurn);
        if (!older.length) {
            c.hasOlder = false;
            return false;
        }
        const beforeLength = c.turns.length;
        let turns = prependOlderTurns(c.turns, older);
        if (turns.length === c.turns.length) {
            c.hasOlder = r?.hasOlder === true;
            return false;
        }
        const added = turns.length - beforeLength;
        if (typeof c.turnStart === "number") c.turnStart = Math.max(0, c.turnStart - added);
        if (turns.length > MAX_WINDOW_TURNS) {
            const drop = turns.length - MAX_WINDOW_TURNS;
            turns = turns.slice(0, MAX_WINDOW_TURNS);
            c.turnsNewer += drop;
        }
        c.turns = turns;
        c.turnsSig = JSON.stringify({ newer: c.turnsNewer, turns });
        c.loaded = true;
        c.hasOlder = r?.hasOlder === true;
        return true;
    }

    function applyFull(id, r, requestedAt) {
        const c = C.conv(id);
        applyMeta(c, r);
        const incoming = (Array.isArray(r?.turns) ? r.turns : []).map(normalizeTurn);
        const sig = JSON.stringify(incoming);
        let changed = !c.loaded || sig !== c.turnsSig || c.windowed !== false;
        if (c.windowed !== false && c.loaded) c.windowReplaced = true;
        c.turns = incoming;
        c.turnsSig = sig;
        c.loaded = true;
        c.fetchedAt = Date.now();
        c.windowed = false;
        c.turnsNewer = 0;
        c.hasOlder = false;
        c.newerGap = false;
        c.turnStart = 0;
        c.latestKey = incoming.length ? turnKeyOf(incoming[incoming.length - 1]) : "";
        c.etag = "";
        if (reconcilePending(c, incoming)) changed = true;
        if (syncPending(c, r?.pendingMessages, incoming)) changed = true;
        if (reconcilePending(c, incoming)) changed = true;
        if (settleLive(c, id, r || {}, incoming, requestedAt)) changed = true;
        return changed;
    }

    async function loadLatest(id) {
        const requestedAt = Date.now();
        const c = C.conv(id);
        const res = await T.api.conversation(id, { limit: WINDOW_LIMIT, before: 0, etag: c.etag });
        if (res.notModified) {
            c.loaded = true;
            c.fetchedAt = Date.now();
            return false;
        }
        return applyLatest(id, res.data, res.etag, requestedAt);
    }

    async function loadOlder(id) {
        const c = C.conv(id);
        if (c.windowed === false || !c.hasOlder) return false;
        const before = c.turnsNewer + c.turns.length;
        const key = pageKey(before);
        const gen = c.latestKey;
        let page = prefetchPages.get(key);
        if (page) prefetchPages.delete(key);
        else page = await T.turnPages?.get(id, gen, before);
        if (!page) {
            page = await fetchOlderPage(id, before);
            if (page?.turns?.length) void T.turnPages?.put(id, gen, page);
        }
        if (!page || c.latestKey !== gen) return false;
        const changed = applyOlder(id, page);
        if (changed) scheduleOlderPrefetch(prefetchToken, 0);
        return changed;
    }

    async function loadFull(id) {
        const requestedAt = Date.now();
        const res = await T.api.conversation(id, { full: true });
        return applyFull(id, res.data || res, requestedAt);
    }

    async function loadLatestWindow(id) {
        const requestedAt = Date.now();
        const res = await T.api.conversation(id, { limit: WINDOW_LIMIT, before: 0 });
        if (res.notModified) return false;
        const data = res.data || {};
        const c = C.conv(id);
        const incoming = (Array.isArray(data.turns) ? data.turns : []).map(normalizeTurn);
        applyMeta(c, data);
        c.turns = incoming;
        c.turnsSig = JSON.stringify({ newer: 0, turns: incoming });
        c.loaded = true;
        c.windowed = true;
        c.windowReplaced = true;
        c.turnStart = 0;
        c.turnsNewer = 0;
        c.hasOlder = data.hasOlder === true;
        c.newerGap = false;
        c.latestKey = incoming.length ? turnKeyOf(incoming[incoming.length - 1]) : "";
        c.etag = res.etag || "";
        c.fetchedAt = Date.now();
        reconcilePending(c, incoming);
        syncPending(c, data.pendingMessages, incoming);
        settleLive(c, id, data, incoming, requestedAt);
        startOlderPrefetch(id, true);
        C.emit("turns", { id });
        return true;
    }

    async function loadAround(id, index) {
        const requestedAt = Date.now();
        const res = await T.api.conversation(id, { limit: WINDOW_LIMIT, around: Math.max(0, Math.floor(Number(index) || 0)) });
        const data = res.data || {};
        const c = C.conv(id);
        const incoming = (Array.isArray(data.turns) ? data.turns : []).map(normalizeTurn);
        applyMeta(c, data);
        c.turns = incoming;
        c.turnsSig = JSON.stringify({ newer: Number(data.newer) || 0, turns: incoming });
        c.loaded = true;
        c.windowed = true;
        c.windowReplaced = true;
        c.turnStart = Math.max(0, Number(data.turnStart) || 0);
        c.turnsNewer = Math.max(0, Number(data.newer) || 0);
        c.hasOlder = data.hasOlder === true;
        c.newerGap = false;
        c.etag = "";
        c.fetchedAt = Date.now();
        if (settleLive(c, id, data, incoming, requestedAt)) c.windowReplaced = true;
        startOlderPrefetch(id, true);
        C.emit("turns", { id });
        return true;
    }

    async function loadNewer(id) {
        const c = C.conv(id);
        if (c.windowed === false) return false;
        const before = Math.max(0, c.turnsNewer - WINDOW_LIMIT);
        const res = await T.api.conversation(id, { limit: WINDOW_LIMIT, before });
        if (res.notModified) return false;
        const data = res.data || {};
        const newer = (Array.isArray(data.turns) ? data.turns : []).map(normalizeTurn);

        if (c.newerGap) {
            c.turns = newer;
            c.turnsNewer = 0;
            c.newerGap = false;
            c.windowReplaced = true;
            c.hasOlder = data.hasOlder === true;
            c.latestKey = newer.length ? turnKeyOf(newer[newer.length - 1]) : "";
        } else {
            const merged = appendNewerTurns(c.turns, newer);
            if (merged.length === c.turns.length && before > 0) {
                c.turnsNewer = Math.max(0, Number(data.newer) || 0);
                return false;
            }
            c.turns = merged;
            c.turnsNewer = Math.max(0, Number(data.newer) || 0);
            if (c.turnsNewer === 0) {
                c.newerGap = false;
                c.latestKey = c.turns.length ? turnKeyOf(c.turns[c.turns.length - 1]) : "";
            }
            if (T.chatCtx?.pinnedBottom && c.turns.length > MAX_WINDOW_TURNS) {
                c.turns = c.turns.slice(-MAX_WINDOW_TURNS);
                c.hasOlder = true;
            }
        }
        c.turnsSig = JSON.stringify({ newer: c.turnsNewer, turns: c.turns });
        c.loaded = true;
        if (c.turnsNewer === 0) {
            applyMeta(c, data);
            if (syncPending(c, data.pendingMessages, newer)) C.emit("pending", { id });
            if (data.live && c.live) applyLiveFields(c.live, data.live);
        }
        startOlderPrefetch(id, true);
        return true;
    }

    const turnJobs = new Map();
    const latestInFlight = new Map();

    function enqueueTurnJob(id, job) {
        const prev = turnJobs.get(id) || Promise.resolve();
        const next = prev
            .catch(() => {
                /* 앞선 구간 요청이 실패해도 다음 요청은 계속한다 */
            })
            .then(job);
        turnJobs.set(id, next);
        const done = () => {
            if (turnJobs.get(id) === next) turnJobs.delete(id);
        };
        next.then(done, done);
        return next;
    }

    function refreshTurns(id, opt = {}) {
        if (!id) return Promise.resolve(false);
        const c = C.conv(id);
        const full = opt.full === true || c.windowed === false;
        if (full) {
            return enqueueTurnJob(id, async () => {
                const changed = await loadFull(id);
                if (changed) C.emit("turns", { id });
                return true;
            });
        }
        const running = latestInFlight.get(id);
        if (running) {
            running.again = true;
            return running.promise;
        }
        const entry = { again: false, promise: null };
        entry.promise = enqueueTurnJob(id, async () => {
            try {
                do {
                    entry.again = false;
                    const changed = await loadLatest(id);
                    if (changed) C.emit("turns", { id });
                    if (entry.again) await new Promise((resolve) => setTimeout(resolve, 300));
                } while (entry.again);
                return true;
            } finally {
                if (latestInFlight.get(id) === entry) latestInFlight.delete(id);
            }
        });
        latestInFlight.set(id, entry);
        return entry.promise;
    }

    function loadOlderTurns(id) {
        if (!id) return Promise.resolve(false);
        const c = C.conv(id);
        if (c.windowed === false || !c.hasOlder) return Promise.resolve(false);
        return enqueueTurnJob(id, async () => {
            const changed = await loadOlder(id);
            if (changed) C.emit("turns_older", { id });
            return changed;
        });
    }

    function loadNewerTurns(id) {
        if (!id) return Promise.resolve(false);
        const c = C.conv(id);
        if (c.windowed === false || (c.turnsNewer <= 0 && !c.newerGap)) return Promise.resolve(false);
        return enqueueTurnJob(id, async () => {
            const changed = await loadNewer(id);
            if (changed) C.emit("turns", { id });
            return changed;
        });
    }

    function loadAroundTurns(id, index) {
        if (!id) return Promise.resolve(false);
        return enqueueTurnJob(id, () => loadAround(id, index));
    }

    function loadLatestWindowTurns(id) {
        if (!id) return Promise.resolve(false);
        return enqueueTurnJob(id, () => loadLatestWindow(id));
    }

    async function refreshTurnsQuietly(id) {
        try {
            return await refreshTurns(id);
        } catch {
            // 실패해도 다음 이벤트나 재접속 때 다시 받는다
            return false;
        }
    }

    const TOUCH_REFRESH_MIN_MS = 2000;
    const touchRefreshAt = new Map();
    const touchTimers = new Map();

    function touchTurns(id) {
        if (!id) return;
        if (id !== C.state.currentId) {
            C.conv(id).fetchedAt = 0;
            return;
        }
        const c = C.conv(id);
        if (c.live) {
            c.fetchedAt = 0;
            return;
        }
        const now = Date.now();
        const wait = Math.max(0, TOUCH_REFRESH_MIN_MS - (now - (touchRefreshAt.get(id) || 0)));
        if (wait === 0) {
            touchRefreshAt.set(id, now);
            void refreshTurnsQuietly(id);
            return;
        }
        if (touchTimers.has(id)) return;
        touchTimers.set(
            id,
            setTimeout(() => {
                touchTimers.delete(id);
                if (C.state.currentId !== id) {
                    C.conv(id).fetchedAt = 0;
                    return;
                }
                touchRefreshAt.set(id, Date.now());
                void refreshTurnsQuietly(id);
            }, wait),
        );
    }

    function lastMessageOf(c) {
        const last = c.turns[c.turns.length - 1];
        return last?.messages?.[last.messages.length - 1];
    }

    function applyUserMessage(id, text, messageId) {
        const c = C.conv(id);
        if (!c) return;
        if (messageId) {
            const pending = c.pending.find((p) => !p.sent && p.text === text);
            if (pending) {
                pending.id = String(messageId);
                pending.sent = true;
            }
        }
        const snippet = String(text || "")
            .replace(/\s+/g, " ")
            .trim()
            .slice(0, 120);
        c.meta = Object.assign({}, c.meta, { updatedAt: new Date().toISOString(), ...(snippet ? { preview: snippet } : {}) });
        C.emit("user_message", { id });
        void refreshTurnsQuietly(id);
    }

    function promoteSpokenToTurn(c, spoken, { stats, attachments, verification }) {
        if (!spoken.length && !attachments.length) return;
        const lastMsg = lastMessageOf(c);
        const tail = spoken.length ? spoken[spoken.length - 1].content : null;
        const already = tail != null && lastMsg?.role === "assistant" && lastMsg.content === tail;
        if (already) return;
        c.turns.push({
            at: new Date().toISOString(),
            status: null,
            messages: spoken,
            stats: stats || null,
            ...(verification ? { verification } : {}),
            attachments,
        });
    }

    function promoteLiveToTurn(c, { intermediate, text, fallback, silent, stats, attachments, verification }) {
        const asAssistant = (content) => ({ role: "assistant", content });
        if (silent) {
            if (intermediate.length) promoteSpokenToTurn(c, intermediate.map(asAssistant), { stats, attachments, verification });
            return;
        }
        const rawFinal = String(text || fallback || "");
        const finalText = isSilentMarkedText(rawFinal) ? "" : rawFinal;
        const spoken = [...intermediate.map(asAssistant), ...(finalText ? [asAssistant(finalText)] : [])];
        promoteSpokenToTurn(c, spoken, { stats, attachments, verification });
    }

    function applyTurnDone(id, text, stats, error, attachments = [], silent = false, verification = null) {
        const c = C.conv(id);
        if (!c) return;
        const hadLive = !!c.live;
        const liveSnap = c.live;
        if (liveSnap) liveSnap.finished = true;
        const fallback = liveSnap && typeof liveSnap.text === "string" ? liveSnap.text : "";
        const intermediate = (liveSnap ? liveSnap.intermediate : []).filter((t) => !isSilentMarkedText(t));
        void (async () => {
            const ok = await refreshTurnsQuietly(id);
            if (!ok) promoteLiveToTurn(c, { intermediate, text, fallback, silent, stats, attachments, verification });
            else {
                const storedTexts = new Set();
                for (const turn of c.turns || []) {
                    for (const m of turn.messages || []) {
                        if (m?.role === "assistant") storedTexts.add(String(m.content || "").trim());
                    }
                }
                const missing = intermediate.filter((t) => !storedTexts.has(String(t || "").trim()));
                if (missing.length) {
                    promoteSpokenToTurn(
                        c,
                        missing.map((content) => ({ role: "assistant", content })),
                        { stats, attachments, verification },
                    );
                    C.emit("turns", { id });
                }
            }
            if (c.live === liveSnap) c.live = ok && c.running ? freshLive(Boolean(c.meta?.runningAutomated)) : null;
            C.emit("live", { id });
            C.emit("turn_done", { id, error: error != null ? error : null, finalized: hadLive });
        })();
        const rawFinal = String(text || fallback || "");
        const snippet = (isSilentMarkedText(rawFinal) ? "" : rawFinal).replace(/\s+/g, " ").trim().slice(0, 120);
        const quietAuto = Boolean(liveSnap?.automated) && !snippet;
        if (quietAuto) return;
        c.meta = Object.assign({}, c.meta, { updatedAt: new Date().toISOString(), ...(snippet && !silent ? { preview: snippet } : {}) });
    }

    C.applySpeaker = applySpeaker;
    C.applyStatus = applyStatus;
    C.applyDelta = applyDelta;
    C.applyLiveSeq = applyLiveSeq;
    C.applySay = applySay;
    C.applyTool = applyTool;
    C.applyToolProgress = applyToolProgress;
    C.applyProgress = applyProgress;
    C.applyAsk = applyAsk;
    C.applyAskResolved = applyAskResolved;
    C.normalizeTurn = normalizeTurn;
    C.turnKeyOf = turnKeyOf;
    C.refreshTurns = refreshTurns;
    C.loadOlderTurns = loadOlderTurns;
    C.loadNewerTurns = loadNewerTurns;
    C.loadAroundTurns = loadAroundTurns;
    C.loadLatestWindow = loadLatestWindowTurns;
    C.startOlderPrefetch = startOlderPrefetch;
    C.touchTurns = touchTurns;
    C.freshLive = freshLive;
    C.applyUserMessage = applyUserMessage;
    C.applyPendingChanged = applyPendingChanged;
    C.applyPendingDelivered = applyPendingDelivered;
    C.applyTurnDone = applyTurnDone;
})(window.Taby);
