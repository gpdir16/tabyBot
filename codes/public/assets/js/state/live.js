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
            startedAt: Date.now(), // 이보다 먼저 보낸 요청의 "실행 중 아님" 응답으로는 지우지 않는다
        };
    }

    // 목록 정렬(updatedAt)을 새 활동 시각으로 맞춘다. 정본은 뒤따르는
    // refreshTurns/upsertMeta가 서버 값으로 덮는다.
    function touchMeta(c, id) {
        c.meta = Object.assign({}, c.meta, { id, updatedAt: new Date().toISOString() });
    }

    // live가 시작되는 전환 지점에서만 "live"를 방출한다(컴포저 정지 버튼 등이 구독).
    // 자동 실행(예약·능동 체크인)은 답이 나오기 전까지 목록 순서를 건드리지 않는다.
    // 침묵으로 끝나면 기록에 남지 않으므로 먼저 올려 두면 순서가 튀었다가 되돌아간다.
    function ensureLive(id, automated = false) {
        const c = C.conv(id);
        if (!c.live) {
            c.live = freshLive(automated);
            if (!automated) touchMeta(c, id);
            C.emit("live", { id });
        }
        return c;
    }

    // 침묵 마커가 붙은 발화는 사용자용이 아니다. 버블로 굳히거나 기록에 남기지 않고 버린다.
    function isSilentMarkedText(t) {
        const s = typeof t === "string" ? t.trim() : "";
        return s.startsWith("__SILENT__") || s.endsWith("__SILENT__");
    }

    // 그룹 대화방: 이벤트를 낸 에이전트(speaker)가 바뀌면 앞 에이전트의 라이브를 접고 새로 연다.
    // 앞 에이전트의 발화는 정본(turns_changed)으로 기록에 들어간다.
    function applySpeaker(id, speaker, automated = false) {
        if (!speaker) return;
        const c = C.conv(id);
        if (c.live?.speaker && c.live.speaker !== speaker) c.live = freshLive(automated);
        ensureLive(id, automated).live.speaker = speaker;
    }

    function applyStatus(id, phase, detail, elapsedMs, automated = false) {
        const c = ensureLive(id, automated);
        if (phase) c.live.phase = phase;
        // 도구 단계로 넘어가면 스트리밍 본문을 치운다. 다만 턴에서 아직 중간 발화가 하나도 없으면
        // 그 본문은 모델이 가장 먼저 출력한 작업 시작 안내이므로, user_say 없이도 중간 발화 버블로 남긴다.
        if (phase === "tools" && c.live.text.trim() && !c.live.intermediate.length) {
            c.live.intermediate.push(c.live.text);
        }
        if (phase === "tools") c.live.text = "";
        c.live.detail = detail || "";
        c.live.elapsedMs = elapsedMs != null ? elapsedMs : c.live.elapsedMs;
        C.emit("status", { id });
    }

    // 서버는 늘어난 부분만 보낸다. offset은 그 조각이 붙을 자리(지금까지의 길이)다.
    function applyDelta(id, offset, text, automated = false) {
        const c = ensureLive(id, automated);
        if (offset === 0) c.live.text = text || "";
        else if (offset === c.live.text.length) c.live.text += text || "";
        // 중간을 놓쳤다(재접속 등). 어긋난 본문을 잇지 않고 다음 본문이 처음부터 올 때까지 비워 둔다.
        else c.live.text = "";
        C.emit("delta", { id });
    }

    // user_say 도구 호출: 모델이 명시적으로 사용자에게 보낸 중간 발화만 버블로 쌓는다.
    function applySay(id, text) {
        const s = String(text || "");
        if (!s.trim() || isSilentMarkedText(s)) return;
        const c = ensureLive(id);
        // 발화는 도구 실행 전에 이미 기록에 적힌다. 정본이 먼저 도착했으면 라이브에 또 쌓지 않는다.
        if (!c.live.intermediate.includes(s) && !runningTurnTexts(c.turns).has(s.trim())) c.live.intermediate.push(s);
        // 자동 실행은 실제로 사용자에게 말을 건 이 시점에 처음으로 목록 순서가 오른다.
        if (c.live.automated) touchMeta(c, id);
        C.emit("status", { id });
    }

    function applyTool(id, name, argsSummary) {
        const c = ensureLive(id);
        c.live.tools.push({ name: name || "", argsSummary: argsSummary || "" });
        C.emit("tool", { id });
    }

    // 도구 실행 시작/종료(tool_progress): 진행 체크리스트를 그리는 재료. 위 applyTool의 카드와는 별개다.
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

    // 모델이 report_progress로 선언한 단계 체크리스트(전체 상태 교체).
    function applyProgress(id, steps) {
        const c = ensureLive(id);
        c.live.progress = Array.isArray(steps) ? steps : [];
        C.emit("progress", { id });
    }

    function applyAsk(id, a) {
        const c = ensureLive(id);
        // 새로고침 뒤 서버 목록으로 되살릴 때 이미 있는 카드는 건드리지 않는다.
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
        // 이력 카드는 서버 정본이 다시 그려질 때까지 이 값으로 답/상태를 낙관적으로 보여 준다.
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
    // 클라이언트가 턴을 직접 조립하면 이벤트 도착/완료 시점 순서로 붙어
    // 전송 직후·생성 중 새로고침·완료·완료 후 새로고침에서 순서가 갈린다.
    // 디스크 히스토리(서버)가 유일한 정본이므로 바뀔 때마다 통째로 다시 읽는다.

    function normalizeTurn(turn) {
        return {
            at: turn.at,
            status: turn.status || null,
            stats: turn.stats || null,
            verification: turn.verification || null,
            attachments: turn.attachments || [],
            // 그룹 대화방: 이 턴을 말한 에이전트 uuid(사용자 턴은 없다).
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
                };
                // 질문 카드는 화면 전용 필드를 그대로 옮겨야 대화를 다시 그려도 질문/답/만료가 남는다.
                if (m.role === "ask") {
                    out.askId = typeof m.askId === "string" ? m.askId : null;
                    out.question = String(m.question || "");
                    out.options = Array.isArray(m.options) ? m.options : [];
                    out.expiresAt = typeof m.expiresAt === "string" ? m.expiresAt : null;
                    out.secret = m.secret || null;
                    // 확인 질문(시크릿 삭제 등)은 자유 입력 없이 선택지만 그린다.
                    out.confirm = m.confirm === true;
                    out.answer = m.answer || null;
                    out.resolved = m.resolved === true;
                    out.error = m.error || null;
                }
                return out;
            }),
        };
    }

    // 실행 중인 턴에 이미 저장된 assistant 발화.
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

    // 정본에 들어온 내 메시지는 낙관적 버블에서 걷어 낸다. 메시지 id로만 맞춘다:
    // 정본에 실제로 나타나기 전에는 지우지 않으므로 보낸 메시지가 화면에서 사라지지 않는다.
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
            at: p.at || null,
            sent: true,
            server: true,
            delivered: p.delivered === true,
        };
    }

    // 서버 id와 화면의 낙관적 id가 어긋난 경우(예전 클라이언트가 id를 못 보낸 경우 등) 같은 메시지를 찾는다.
    // 본문과 첨부 수가 같고 보낸 시각이 가까울 때만 묶는다. 같은 말을 연달아 보낸 경우의 오합치를 줄인다.
    function findOptimisticTwin(c, item) {
        if (!item.text) return null;
        const at = Date.parse(item.at || "");
        return (
            c.pending.find((p) => {
                if (p.server || p.id === item.id) return false;
                if (String(p.text || "") !== item.text) return false;
                if ((p.attachments?.length || 0) !== (item.attachments?.length || 0)) return false;
                const sentAt = Date.parse(p.at || "");
                return !Number.isFinite(at) || !Number.isFinite(sentAt) || Math.abs(at - sentAt) < 5000;
            }) || null
        );
    }

    // 서버의 대기 메시지와 화면의 대기 버블을 맞춘다. 서버에서 사라진 메시지는
    // 취소됐거나(기록에 없음) 이미 실행 턴에 합쳐진 것(기록에 있음)이다.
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
            if (cur.text !== item.text || cur.delivered !== item.delivered || !sameAttachments(cur.attachments, item.attachments)) {
                changed = true;
            }
            Object.assign(cur, item);
            next.push(cur);
        }
        for (const p of c.pending) {
            if (server.has(p.id) || inHistory.has(p.id)) continue;
            // 서버에 한 번이라도 있었는데 지금 없는 메시지는 취소된 것이다.
            if (p.server) continue;
            // 아직 서버 반영 전인 낙관적 버블은 남긴다.
            next.push(p);
        }
        if (next.length !== c.pending.length) changed = true;
        c.pending = next;
        return changed;
    }

    // 편집과 취소 SSE. 보낸 화면에서도 서버 응답 직후 같은 내용을 적용해 즉시 반영한다.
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

    // 대기 메시지가 모델 입력에 들어간 순간. 버블은 체크포인트가 올 때까지 남기고 표시만 바꿔 끼운다.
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

    // 서버의 실행 상태와 새 정본에 맞춰 라이브 상태를 정리한다. 바뀌었으면 true.
    function settleLive(c, id, detail, _incoming, requestedAt) {
        if (detail.running === false) {
            // 서버는 끝났는데 live만 남은 경우(turn_done 유실). 요청을 보낸 뒤에 시작된 live는
            // 새 턴의 것이므로(응답이 그 전 상태다) 건드리지 않는다.
            if (!c.live || c.live.startedAt >= requestedAt) return false;
            c.live = null;
            C.emit("live", { id });
            return true;
        }
        if (detail.running === true && !c.live) {
            // 새로고침·재접속 뒤: 진행 중인 턴을 다음 상태 이벤트를 기다리지 않고 바로 붙인다.
            c.live = freshLive(Boolean(detail.runningAutomated));
            C.emit("live", { id });
            C.emit("status", { id });
            return true;
        }
        return false;
    }

    /* ── 턴 정본 동기화(최근 구간) ─────────────────────────── */
    // 전체 기록은 수 MB다. 화면은 최근 40턴만 받고, 위로 올릴 때 이전 구간을 더 받는다.
    // 서버는 바뀐 게 없으면 ETag 304만 보내므로 새로고침/재방문에서 본문 전송이 없다.
    const WINDOW_LIMIT = 40;
    // 화면에 들고 있는 구간. 80턴(최근 40 + 이전 40)을 넘으면 최신 쪽을 덜어 내고,
    // 아래로 내려갈 때 그 구간을 다시 받는다. DOM 행 수를 일정하게 유지한다.
    const MAX_WINDOW_TURNS = 80;
    // 미리 받아 둘 이전 구간 수. 화면에 그리지는 않고, 스크롤할 때 바로 꺼내 쓴다.
    // 10배 대화 전체(수십 MB)를 한 번에 받으면 현재 대화와 회선을 다투므로 앞부분부터 채운다.
    const PREFETCH_MAX_PAGES = 24;
    const PREFETCH_START_MS = 1200;
    const PREFETCH_GAP_MS = 250;

    function turnKeyOf(turn) {
        const first = turn?.messages?.[0];
        return `${turn?.at || ""}|${(turn?.messages || []).length}|${first?.id || ""}`;
    }

    // 최신 구간을 기존 화면에 합친다. 겹치는 턴을 찾으면 그 앞(더 오래된)은 그대로 두고
    // 겹친 지점부터 새 구간으로 바꾼다. 겹치지 않으면(아주 오래된 캐시) 새 구간으로 갈아 끼운다.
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
    // 스크롤할 때마다 네트워크를 기다리지 않도록 현재 창 바로 앞의 구간들을
    // 백그라운드에서 조금씩 받아 둔다. 한 번에 한 구간만, 화면 작업이 없을 때만.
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
        // 생성 중에는 현재 대화의 응답이 우선이다.
        if (c.live) {
            scheduleOlderPrefetch(token, 3000);
            return;
        }
        const before = prefetchCursor;
        if (!(before > 0)) return;
        let saved = false;
        try {
            // 지난번에 이미 받아 둔 구간이면 네트워크를 타지 않는다.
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
            // 가까운 구간만 메모리에 둔다. 전체는 IndexedDB에 있어 메모리를 지킨다.
            if (prefetchPages.size < PREFETCH_MAX_PAGES) prefetchPages.set(pageKey(page.before), page);
            prefetchCursor = page.before + page.turns.length;
            // IndexedDB를 쓸 수 없으면 메모리 한도까지만 받고 멈춘다(받고 버리는 낭비 방지).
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
        // 턴이 바뀌지 않았는데 다시 시작하면 이미 받아 둔 구간을 버리게 된다.
        if (!force && prefetchId === id && prefetchGen === c.latestKey && (prefetchPages.size || prefetchTimer)) return;
        clearOlderPrefetch();
        prefetchId = id;
        prefetchGen = c.latestKey;
        prefetchCursor = c.turnsNewer + c.turns.length;
        // 최신 턴이 바뀐 세대의 구간은 위치가 어긋난다. 백그라운드에서 정리한다.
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

    // 최신 구간 응답. c.turnsNewer > 0(예전 구간을 보고 있음)이면 화면을 건드리지 않는다.
    function applyLatest(id, r, etag, requestedAt) {
        const c = C.conv(id);
        applyMeta(c, r);
        const incoming = (Array.isArray(r?.turns) ? r.turns : []).map(normalizeTurn);

        if (c.turnsNewer > 0) {
            // 예전 구간을 보는 중. 최신 내용은 아래로 내려갈 때 새로 받는다.
            // 새 턴 수만큼 "위쪽에 아직 안 받은 구간"이 늘어난다(최신 구간과의 거리 유지).
            const newest = incoming[incoming.length - 1];
            if (newest && c.latestKey) {
                const at = incoming.findIndex((turn) => turnKeyOf(turn) === c.latestKey);
                if (at >= 0) c.turnsNewer += incoming.length - 1 - at;
                else c.newerGap = true; // 40턴 넘게 쌓여 최신 구간만으로는 거리를 알 수 없다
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
            return false;
        }

        const merged = c.loaded ? mergeLatestTurns(c.turns, incoming) : { turns: incoming, replaced: false };
        let turns = merged.turns;
        c.windowReplaced = merged.replaced === true;
        if (c.windowReplaced) c.turnStart = 0;
        c.newerGap = false;
        if (incoming.length) c.latestKey = turnKeyOf(incoming[incoming.length - 1]);
        // 하단에 있을 때는 최근 창 크기를 유지한다. 위로 올려 읽는 중이면 그대로 둔다.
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

    // 예전 구간 응답: 현재 창 앞에 붙인다. 보고 있던 위치는 렌더러가 앵커로 잡는다.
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
        // 위로 깊이 들어가도 DOM이 무한히 커지지 않게 최신 쪽을 덜어 낸다.
        // 덜어 낸 만큼은 "아직 안 받은 최신 구간"으로 기록해 두고, 아래로 내려갈 때 다시 받는다.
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

    // 전체 기록(검색 점프 등). 일반 화면에서는 쓰지 않는다.
    function applyFull(id, r, requestedAt) {
        const c = C.conv(id);
        applyMeta(c, r);
        const incoming = (Array.isArray(r?.turns) ? r.turns : []).map(normalizeTurn);
        const sig = JSON.stringify(incoming);
        let changed = !c.loaded || sig !== c.turnsSig || c.windowed !== false;
        // 구간 화면에서 전체 기록으로 바뀌면 그리기 시작 인덱스가 전혀 다른 메시지를 가리킨다.
        // 렌더러가 최근 30개부터 다시 그리도록 표시한다(검색 점프는 그 뒤 대상까지 펼친다).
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
        // 기다리는 사이 새 턴이 와서 위치가 바뀌었으면 이 구간은 버린다.
        if (!page || c.latestKey !== gen) return false;
        const changed = applyOlder(id, page);
        // 한 구간을 꺼내 썼으니 빈자리를 이어서 채운다.
        if (changed) scheduleOlderPrefetch(prefetchToken, 0);
        return changed;
    }

    async function loadFull(id) {
        const requestedAt = Date.now();
        const res = await T.api.conversation(id, { full: true });
        return applyFull(id, res.data || res, requestedAt);
    }

    // 검색 점프·예전 구간에서 최신으로 돌아온다. 40턴만 받아 통째로 갈아 끼운다.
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

    // 검색 결과의 절대 턴 인덱스 주변 구간. 전체 기록을 받지 않고 그 위치로 점프한다.
    async function loadAround(id, index) {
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
        startOlderPrefetch(id, true);
        C.emit("turns", { id });
        return true;
    }

    // 아래로 내려갈 때 덜어 냈던 최신 구간을 다시 붙인다.
    async function loadNewer(id) {
        const c = C.conv(id);
        if (c.windowed === false) return false;
        const before = Math.max(0, c.turnsNewer - WINDOW_LIMIT);
        const res = await T.api.conversation(id, { limit: WINDOW_LIMIT, before });
        if (res.notModified) return false;
        const data = res.data || {};
        const newer = (Array.isArray(data.turns) ? data.turns : []).map(normalizeTurn);

        // 40턴 넘게 쌓여 중간 구간을 건너뛰어야 하는 경우: 최신 구간으로 교체한다.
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
                // 겹치기만 한 구간이면 커서만 줄여 다음 스크롤에서 이어 받는다.
                c.turnsNewer = Math.max(0, Number(data.newer) || 0);
                return false;
            }
            c.turns = merged;
            c.turnsNewer = Math.max(0, Number(data.newer) || 0);
            // 최신 구간까지 닿았으면 화면 아래에 덜어 둔 구간이 남아 있지 않다.
            if (c.turnsNewer === 0) {
                c.newerGap = false;
                c.latestKey = c.turns.length ? turnKeyOf(c.turns[c.turns.length - 1]) : "";
            }
            // 하단에 있을 때만 오래된 쪽을 덜어 내 행 수를 되돌린다.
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
        }
        startOlderPrefetch(id, true);
        return true;
    }

    // 대화당 요청은 한 번에 하나만 보낸다. 최신/이전 구간이 겹치면 순서대로 처리한다.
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
        // 전체 기록은 검색 점프처럼 드문 경우에만 쓴다. 다른 구간 요청 뒤에 한 번만 실행하고,
        // 최신 구간 요청과 섞이지 않게 별도 작업으로 큐에 넣는다.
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
                    // 연속 이벤트가 와도 한 번은 쉬어 화면이 굳지 않게 한다.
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

    // 위로 올릴 때 이전 구간을 더 받는다. 동시에 여러 번 불려도 큐에서 순서대로 처리된다.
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

    // 아래로 내려갈 때 덜어 둔 최신 구간을 붙인다.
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

    // 정본이 바뀌었다는 신호. 보고 있는 대화는 다시 읽되, 체크포인트가 연달아 오면
    // 1초에 한 번으로 묶는다(긴 기록을 초당 여러 번 받아 화면이 멈추는 것을 막는다).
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
        // 실행 중인 턴은 라이브 블록이 이미 그리고 있고, 턴이 끝날 때 applyTurnDone이
        // 정본을 한 번 읽는다. 체크포인트마다 800KB 기록을 다시 받지 않는다.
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

    // 다른 탭·기기에서 보낸 것까지 포함해, 사용자 메시지가 접수됐다는 알림.
    // 이 탭이 보낸 메시지의 낙관적 버블은 정본에 같은 id가 나타날 때 reconcilePending이 걷어 낸다.
    function applyUserMessage(id, text, messageId) {
        const c = C.conv(id);
        if (!c) return;
        // 서버가 접수한 id가 이 화면의 낙관적 버블과 다를 수 있다(예전 클라이언트 id 거절 등).
        // 같은 본문의 아직 전송 중인 버블 하나를 서버 id로 맞춰 두면 취소와 수정, 중복 제거가 함께 맞는다.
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

    // 정본을 읽지 못했을 때, 라이브로 보여 준 발화를 로컬 턴으로 남긴다.
    // 같은 발화가 이미 마지막 메시지면 다시 넣지 않는다.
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

    // 정본 읽기 실패 폴백: 라이브 내용을 로컬 턴으로 승격한다.
    function promoteLiveToTurn(c, { intermediate, text, fallback, silent, stats, attachments, verification }) {
        const asAssistant = (content) => ({ role: "assistant", content });
        if (silent) {
            // 침묵 마커는 마지막 답변 한 개만 숨긴다. 이미 보여준 중간 발화는
            // 회수하지 않고 그대로 메신저 기록에 남긴다.
            if (intermediate.length) promoteSpokenToTurn(c, intermediate.map(asAssistant), { stats, attachments, verification });
            return;
        }
        // 라이브가 없거나 SSE text가 비어도, 스트림에 쌓인 본문이 있으면 턴으로 남긴다.
        // 그렇지 않으면 답이 DOM에서 사라지고 새로고침 전까지 안 보인다.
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
        const fallback = liveSnap && typeof liveSnap.text === "string" ? liveSnap.text : "";
        // user_say로 이미 전달된 중간 발화는 메신저 기록에 남긴다.
        // 라이브에서 이미 보여준 말을 완료 시점에 지우지 않는다.
        const intermediate = (liveSnap ? liveSnap.intermediate : []).filter((t) => !isSilentMarkedText(t));
        void (async () => {
            const ok = await refreshTurnsQuietly(id);
            if (!ok) promoteLiveToTurn(c, { intermediate, text, fallback, silent, stats, attachments, verification });
            else {
                // 서버 정본에는 user_say로 보낸 중간 발화가 들어 있지 않다.
                // 새로 읽어온 기록에 그 발화가 없으면 라이브에서만 보이던 말이 사라지므로 로컬 기록에 남긴다.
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
            // 정본이 턴을 저장한 뒤에만 live를 해제한다. 답 버블이 깜빡 사라지지 않게.
            // 서버가 곧바로 다음 턴(끝나기 직전에 보낸 메시지)을 돌리고 있으면 새 라이브로 갈아 끼운다.
            if (c.live === liveSnap) c.live = ok && c.running ? freshLive(Boolean(c.meta?.runningAutomated)) : null;
            C.emit("live", { id });
            C.emit("turn_done", { id, error: error != null ? error : null, finalized: hadLive });
        })();
        const rawFinal = String(text || fallback || "");
        const snippet = (isSilentMarkedText(rawFinal) ? "" : rawFinal).replace(/\s+/g, " ").trim().slice(0, 120);
        // 자동 실행이 말없이 끝났으면 기록에 남은 것이 없으므로 순서도 그대로 둔다.
        const quietAuto = Boolean(liveSnap?.automated) && !snippet;
        if (quietAuto) return;
        c.meta = Object.assign({}, c.meta, { updatedAt: new Date().toISOString(), ...(snippet && !silent ? { preview: snippet } : {}) });
    }

    C.applySpeaker = applySpeaker;
    C.applyStatus = applyStatus;
    C.applyDelta = applyDelta;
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
    C.prefetchStats = () => ({ id: prefetchId, pages: prefetchPages.size, cursor: prefetchCursor, token: prefetchToken });
    C.touchTurns = touchTurns;
    C.freshLive = freshLive;
    C.applyUserMessage = applyUserMessage;
    C.applyPendingChanged = applyPendingChanged;
    C.applyPendingDelivered = applyPendingDelivered;
    C.applyTurnDone = applyTurnDone;
})(window.Taby);
