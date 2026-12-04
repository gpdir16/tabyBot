/* tabyBot 웹 클라이언트: 대화 렌더링, 라이브 블록, 메시지 전송. */
((T) => {
    "use strict";

    T.chatCtx ??= {};
    const C = T.chatCtx;
    const { state } = T;
    const t = (k, v) => T.i18n.t(k, v);
    const thread = document.getElementById("thread");
    const scroller = document.getElementById("scroller");

    // 긴 대화는 최근 메시지부터 나눠 그림. 처음에는 화면을 채울 만큼만 그려 바로 뜨게 하고,
    // 위로 올리면 PAGE개씩 앞에 덧붙임.
    const FIRST_PAGE = 30;
    // 구간 API가 40턴씩 준다. 한 번에 더 그리면 아이폰에서 스크롤이 무거워진다.
    const PAGE = 40;
    const LOAD_MORE_PX = 1200;
    const renderFrom = new Map(); // convId → 그리기 시작하는 보이는 메시지 인덱스
    let visibleRefs = []; // 마지막으로 그린 대화의 보이는 메시지 [{ t, mi }] (인덱스 = data-midx)
    let drawn = null; // 마지막으로 그린 대화의 { c, visible, lastOfTurn }: 앞에 덧붙일 때 씀
    let drawnBase = 0; // visible의 0번이 서버 전체에서 몇 번째 턴인지(검색 점프 구간)

    /* ── 렌더 ───────────────────────────────────────────────── */
    // __SILENT__ 마커가 앞/뒤에 붙은 발화도 침묵 판정으로 본다(서버 toDisplayTurns와 동일 규칙).
    function isSilentMarked(text) {
        const s = String(text || "").trim();
        return s.startsWith("__SILENT__") || s.endsWith("__SILENT__");
    }

    // 대화의 화면용 메시지 목록을 만든다. 렌더와 이전 구간 삽입 때의
    // 행 수 계산이 같은 규칙을 쓰도록 한 곳에 둔다.
    function collectVisible(c) {
        const flat = [];
        c.turns.forEach((turn, ti) => {
            const messages = turn.messages || [];
            messages.forEach((m, index) => {
                flat.push({ m, turn, t: ti, mi: index, stats: turn.stats });
            });
        });
        // 서버 히스토리의 role:"tool" 메시지(JSON 원문)는 화면에 버블로 그리지 않는다.
        // 라이브에서는 툴 카드로 표시되므로 새로고침 화면과의 일관성을 위해 제외.
        const visible = flat.filter((f) => {
            if (f.m.role === "tool") return false;
            const text = typeof f.m.content === "string" ? f.m.content.trim() : "";
            if (f.m.role === "assistant") {
                if (!text && !(f.m.attachments || []).length) return false;
                if (isSilentMarked(text)) return false;
            }
            if (f.m.role === "user" && text.includes("[tabybot-scheduled]")) return false;
            return true;
        });
        // 에이전트가 보낸 파일(턴 첨부)은 턴의 마지막 "보이는" assistant 버블에만 붙인다.
        // 기록상의 마지막 assistant 발화가 화면에서 빠지는 경우(빈 본문, 침묵 마커)에 붙이면 파일이 사라진다.
        const lastAssistantOfTurn = new Map();
        for (const f of visible) {
            f.attachments = [];
            if (f.m.role === "assistant") lastAssistantOfTurn.set(f.turn, f);
        }
        for (const f of lastAssistantOfTurn.values()) {
            const atts = f.turn.attachments;
            if (atts?.length) f.attachments = atts;
        }

        // 통계 푸터는 턴의 마지막 보이는 assistant 버블에만 단다. 중간 발화마다 달리지 않게.
        const lastOfTurn = new Map();
        visible.forEach((f, i) => {
            if (f.m.role === "assistant") lastOfTurn.set(f.turn, i);
        });
        return { visible, lastOfTurn };
    }

    // mem === undefined: 같은 대화 재렌더. 지금 위치 유지. null: 하단으로. 객체: 그 위치로 복원.
    function renderConversation(mem) {
        const keep = mem === undefined ? C.captureScroll() : mem;
        const same = C.renderedId === state.state.currentId;
        C.liveEls = null;
        C.renderedId = state.state.currentId;
        if (C.bubbleRo) C.bubbleRo.disconnect();
        thread.textContent = "";
        const c = state.currentConv();
        const prevVisible = drawn?.visible?.length ?? 0;

        if (!c) {
            visibleRefs = [];
            drawn = null;
            C.askedIds = new Set();
            thread.append(C.buildEmptyState());
            C.refreshHeader();
            C.restoreScroll(keep);
            return;
        }

        const { visible, lastOfTurn } = collectVisible(c);
        drawnBase = Number(c.turnStart) || 0;
        visibleRefs = visible.map((f) => ({ t: f.t + drawnBase, mi: f.mi }));
        // 이력에 이미 자리 잡은 질문은 라이브 블록에 중복으로 띄우지 않는다.
        C.askedIds = new Set(visible.filter((f) => f.m.role === "ask" && f.m.askId).map((f) => f.m.askId));
        drawn = { c, visible, lastOfTurn };

        // 다른 대화로 오면 최근 FIRST_PAGE개부터. 같은 대화를 다시 그리면 그리던 범위를 유지함.
        // 복원할 위치의 메시지가 범위 밖이면 그 앞까지 넓힘.
        const id = String(state.state.currentId);
        // 창이 통째로 바뀌었거나(스냅샷 → 서버, 구간 → 전체 검색 점프), 빈 화면에
        // 첫 데이터가 들어온 경우에는 최근 30개부터 그린다. 빈 화면이 renderFrom을
        // 0으로 잡아 두면 첫 로드에서 전체 행을 그리게 된다.
        const firstPaint = prevVisible === 0 && visible.length > FIRST_PAGE;
        const replaced = c.windowReplaced === true || firstPaint;
        if (c.windowReplaced === true) c.windowReplaced = false;
        const keepToRestore = replaced ? null : keep;
        let from = same && !replaced && renderFrom.has(id) ? renderFrom.get(id) : Math.max(0, visible.length - FIRST_PAGE);
        // 같은 대화를 다시 그릴 때는 위로 올려 그려 둔 구간을 유지한다.
        // 새 대화/창이 크게 바뀐 경우에만 최근 30개로 제한한다.
        if (!same || replaced) from = Math.min(from, Math.max(0, visible.length - FIRST_PAGE));
        from = Math.max(0, Math.min(from, visible.length));
        renderFrom.set(id, from);

        // 봇 스레드 상단 안내는 대화 맨 앞까지 그렸을 때만 표시(새로고침/전환과 무관하게 일관).
        // 아직 기록을 받는 중이면 비워 둔다. 안내가 떴다가 메시지에 밀려 사라지지 않게.
        if (from === 0 && (c.loaded || state.state.offline)) thread.append(C.buildEmptyState());

        thread.append(buildRows(from, visible.length));

        // 아직 정본에 나타나지 않은 내 메시지(낙관적 버블)
        for (const p of c.pending) thread.append(buildPendingRow(p));

        if (c.live) mountLive(c.live);

        C.refreshHeader();
        C.restoreScroll(keepToRestore);
        requestAnimationFrame(() => {
            C.fitBubblesIn(thread);
            // 버블 재측정·이미지 로드 등으로 높이가 늘어나면 하단 고정 의도가
            // 실제 위치보다 짧게 끝난다. 레이아웃 확정 뒤 한 번 더 맞춘다.
            if (keepToRestore?.pinned && C.pinnedBottom) C.scrollToBottom(false);
        });
    }

    // 그룹 대화방: 에이전트가 바뀌는 첫 발화에만 이름표를 단다. 이름표를 달 에이전트 uuid, 아니면 null.
    function speakerLabelAt(visible, i) {
        const f = visible[i];
        const speaker = f.m.role !== "user" && f.m.role !== "notice" ? f.turn.speaker || null : null;
        const prev = i > 0 ? visible[i - 1] : null;
        return speaker && !(prev && prev.m.role !== "user" && prev.m.role !== "notice" && prev.turn.speaker === speaker) ? speaker : null;
    }

    // 보이는 메시지 [from, to)의 행과 날짜 구분선을 만듦.
    function buildRows(from, to) {
        const { visible, lastOfTurn } = drawn;
        const frag = document.createDocumentFragment();
        let lastDayKey = null;
        for (let i = from; i < to; i++) {
            const f = visible[i];
            let el;
            const msgAt = f.m.at || f.turn.at;
            const dayKey = C.dayKeyOf(msgAt);
            if (dayKey && dayKey !== lastDayKey) {
                lastDayKey = dayKey;
                frag.append(T.h("div", { class: "date-sep", role: "separator" }, [T.h("span", { text: C.fmtMsgDate(msgAt) })]));
            }
            const label = speakerLabelAt(visible, i);
            if (f.m.role === "notice") {
                // 방의 안내 줄(응답 실패, 상한 도달): 가운데 한 줄. 이름표와 통계는 달지 않는다.
                el = T.h("div", { class: "thread-intro room-notice", role: "status" }, [T.h("span", { text: f.m.content || "" })]);
            } else if (f.m.role === "ask") {
                const stack = T.h("div", { class: "msg-stack" }, [C.buildAskCard(f.m)]);
                if (label) stack.prepend(C.buildSpeakerLabel(label, f.turn.speakerName));
                el = T.h("div", { class: "msg-row assistant ask-row" }, [stack]);
            } else if (f.m.role === "user") {
                const text = f.m.content || (f.m.isParts && !f.m.attachments?.length && !f.m.imageUrl ? t("imagePlaceholder") : "");
                el = C.buildUserMessage(text, f.m.imageUrl, false, f.m.attachments, msgAt);
            } else {
                el = C.buildAssistant(f.m.content || "", {
                    stats: lastOfTurn.get(f.turn) === i ? f.stats : null,
                    verification: lastOfTurn.get(f.turn) === i ? f.turn.verification : null,
                    attachments: f.attachments,
                    at: msgAt,
                    speaker: label,
                    speakerName: f.turn.speakerName,
                });
            }
            if (f.m.role !== "user" && f.m.role !== "notice" && f.turn.speaker) el.dataset.speaker = f.turn.speaker;
            el.dataset.midx = String(i); // 딥링크 ?m=<인덱스> 대상
            el.dataset.t = String(f.t + drawnBase); // 검색 결과 네비게이션: 절대 턴/메시지 인덱스
            el.dataset.m = String(f.mi);
            frag.append(el);
            C.watchBubble(el.querySelector(".bubble"));
        }
        return frag;
    }

    // 서버에서 이전 구간을 받은 뒤: 보던 메시지를 앵커로 잡아 두고, 새 구간이 위에 붙은 만큼
    // 앵커 인덱스를 밀어 화면 위치를 유지한다. DOM을 처음부터 다시 그리므로 날짜 구분선도 맞는다.
    function renderOlderTurns() {
        const c = state.currentConv();
        if (!c || !drawn) return;
        const keep = C.captureScroll();
        const nextVisible = collectVisible(c).visible.length;
        const added = Math.max(0, nextVisible - (drawn.visible?.length || 0));
        if (!keep?.pinned && keep?.midx != null && added) keep.midx = String(Number(keep.midx) + added);
        renderConversation(keep);
    }

    // 이전 메시지를 맨 앞에 덧붙임. 이미 그린 행은 다시 만들지 않고, 보던 행은 화면에서 같은 자리에 둠.
    function prependRows(to) {
        const id = String(state.state.currentId);
        const old = renderFrom.get(id) ?? 0;
        if (!drawn || to >= old) return;
        const anchor = thread.querySelector(".msg-row[data-midx]");
        const before = anchor?.getBoundingClientRect().top;
        // 덧붙인 마지막 메시지와 같은 날이면 기존 맨 위 날짜 구분선은 겹치므로 뺌.
        const first = thread.firstElementChild;
        const at = (i) => drawn.visible[i].m.at || drawn.visible[i].turn.at;
        if (first?.classList.contains("date-sep") && C.dayKeyOf(at(old - 1)) === C.dayKeyOf(at(old))) first.remove();
        const frag = buildRows(to, old);
        if (to === 0 && (drawn.c.loaded || state.state.offline)) frag.prepend(C.buildEmptyState());
        thread.prepend(frag);
        renderFrom.set(id, to);
        if (anchor) scroller.scrollTop += anchor.getBoundingClientRect().top - before;
    }

    // 보이는 메시지 인덱스 i가 그려져 있게 함. 범위 밖이면 그 앞까지 넓혀 다시 그림.
    function revealIndex(i) {
        const id = String(state.state.currentId);
        if (!Number.isInteger(i) || i < 0 || (renderFrom.get(id) ?? 0) <= i) return;
        prependRows(Math.max(0, i - 20));
    }

    // 서버 인덱스(턴/메시지)로 찾아 그려지게 함. 검색 결과 이동용.
    function revealTurnMessage(t, m) {
        revealIndex(visibleRefs.findIndex((r) => r.t === t && r.mi === m));
    }

    // 맨 위 가까이 오면 이전 메시지를 더 그린다. 화면 창에 있는 이전 행을 먼저 붙이고,
    // 창의 맨 앞에 닿으면 서버에서 그 이전 구간을 받아 온다.
    let loadingMore = false;
    let loadingOlder = false;
    scroller.addEventListener("scroll", () => {
        if (loadingMore || scroller.scrollTop > LOAD_MORE_PX || !C.chatVisible()) return;
        const id = String(state.state.currentId);
        const from = renderFrom.get(id) ?? 0;
        const c = state.currentConv();
        if (!c || C.renderedId !== state.state.currentId) return;
        // 다음 구간을 미리 받아 둔다. 사용자가 맨 위에 닿기 전에 도착하면 끊김이 없다.
        if (c.windowed !== false && c.hasOlder && !loadingOlder) {
            loadingOlder = true;
            state
                .loadOlderTurns(id)
                .catch(() => {
                    /* 실패해도 다음 스크롤에서 다시 시도한다 */
                })
                .finally(() => {
                    loadingOlder = false;
                });
        }
        if (!from) return;
        loadingMore = true;
        requestAnimationFrame(() => {
            loadingMore = false;
            if (C.renderedId === state.state.currentId) prependRows(Math.max(0, from - PAGE));
        });
    });

    // 아래 끝에 닿으면 덜어 둔 최신 구간을 다시 붙인다. 위로 깊이 들어가도
    // 화면 창은 MAX_WINDOW_TURNS 안에서 유지되므로 수천 행이 쌓이지 않는다.
    let loadingNewer = false;
    scroller.addEventListener("scroll", () => {
        if (!C.chatVisible() || loadingNewer) return;
        const c = state.currentConv();
        if (!c || c.windowed === false || (c.turnsNewer <= 0 && !c.newerGap)) return;
        const bottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
        if (bottom > LOAD_MORE_PX) return;
        loadingNewer = true;
        state
            .loadNewerTurns(String(state.state.currentId))
            .catch(() => {
                /* 실패해도 다음 스크롤에서 다시 시도한다 */
            })
            .finally(() => {
                loadingNewer = false;
            });
    });

    /* ── 라이브 블록 ────────────────────────────────────────── */
    const PHASE_KEY = {
        generating: "generating",
        thinking: "thinking",
        tools: "runningTool",
        verifying: "verifying",
        compressing: "compressing",
        self_improving: "selfImproving",
        searching: "searching",
    };

    function mountLive(live) {
        const root = T.h("div", { class: "msg-row assistant live" });
        const shimmerEl = T.h("span", { class: "shimmer", text: "●●●" });
        const statusEl = T.h("div", { class: "gen-label", role: "status" }, [shimmerEl]);
        const interEl = T.h("div", { class: "live-inter hidden" });
        const toolsEl = T.h("div", { class: "tool-stack hidden" });
        const asksEl = T.h("div", { class: "asks hidden" });
        const textEl = T.h("div", { class: "live-text" });
        const bubble = T.h("div", { class: "bubble" }, [statusEl, textEl]);
        const speakerEl = T.h("div", { class: "live-speaker" });
        root.append(T.h("div", { class: "msg-stack" }, [speakerEl, interEl, toolsEl, asksEl, bubble]));
        thread.append(root);
        // 생성 중인 답변. 다시 그려 붙여도 이미 보여 준 부분부터 이어서 푼다(live.streamShown).
        const stream = T.mdStream.create(textEl, {
            shown: live.streamShown || 0,
            onProgress(n) {
                live.streamShown = n;
            },
            onRender() {
                const shown = Boolean(stream?.text.trim());
                statusEl.classList.toggle("hidden", shown);
                if (C.pinnedBottom) C.scrollToBottom(false);
                C.updateJump();
                C.fitBubbleRadius(bubble);
            },
        });
        C.liveEls = {
            live,
            root,
            bubble,
            speakerEl,
            speaker: null,
            statusEl,
            toolsEl,
            asksEl,
            interEl,
            stream,
            progressSig: null,
            interN: -1,
            askSig: "",
            labelKey: null,
        };
        C.watchBubble(bubble);
        syncLive(live);
    }

    function syncLive(live) {
        if (!C.liveEls) return;

        // 그룹 대화방: 지금 답하는 에이전트의 이름표. 바로 위 기록이 같은 에이전트의 발화면 생략한다.
        if (live.speaker !== C.liveEls.speaker) {
            C.liveEls.speaker = live.speaker || null;
            const prev = C.liveEls.root.previousElementSibling;
            const same = prev?.classList.contains("assistant") && prev.dataset.speaker === live.speaker;
            C.liveEls.speakerEl.replaceChildren(...(live.speaker && !same ? [C.buildSpeakerLabel(live.speaker)] : []));
        }

        // 원은 고정. 글자를 갈아끼우면 shimmer가 끊긴다.
        const key = PHASE_KEY[live.phase] || "generating";
        if (C.liveEls.labelKey !== key) {
            C.liveEls.labelKey = key;
            C.liveEls.statusEl.setAttribute("aria-label", t(key));
        }

        // 생성 중인 본문. 자동 실행은 침묵으로 끝날 수 있어 답이 확정되기 전에는 보이지 않는다(목록 미리보기와 같다).
        const text = live.automated ? "" : live.text;
        C.liveEls.stream.update(text);
        if (!text) C.liveEls.statusEl.classList.remove("hidden");

        // 중간 라운드 텍스트(툴 호출 전 코멘트): 새로고침 시 히스토리에 남는 것과 동일하게 표시
        if (live.intermediate.length !== C.liveEls.interN) {
            C.liveEls.interN = live.intermediate.length;
            C.liveEls.interEl.replaceChildren(
                ...live.intermediate.map((text) => {
                    const bubble = T.h("div", { class: "bubble inter" }, [T.md.render(text)]);
                    C.enhanceFileLinks(bubble);
                    return bubble;
                }),
            );
            C.liveEls.interEl.classList.toggle("hidden", !live.intermediate.length);
        }

        // 작업 진행 체크리스트(report_progress가 선언한 단계). 단계·도구 변화를 시그니처로 감지한다.
        const progressSig = `${live.progress?.length || 0}:${live.progress?.filter((s) => s.done).length || 0}:${live.tools.length}:${live.tools.some((x) => x.phase !== "end") ? 1 : 0}`;
        if (progressSig !== C.liveEls.progressSig) {
            C.liveEls.progressSig = progressSig;
            T.progressUI.render(C.liveEls.toolsEl, live);
            // 단계가 채워지거나 늘어날 때 답변 하단 고정이면 부드럽게 따라 내려간다.
            if (C.pinnedBottom) C.scrollToBottom(true);
        }
        // 단계 체크리스트가 "작업 중"을 대신 보여 주는 동안에는 ●●● 거품 껍데기를 숨긴다.
        // 텍스트가 없는 라이브 버블은 24×14px 조각으로 남아 깨져 보인다(CSS :has와 이중 보장).
        C.liveEls.bubble.classList.toggle("hidden", !live.text && (live.progress?.length || 0) > 0);

        // ask 카드(답변/해제 상태 변화도 재구성). 이력에 이미 저장된 질문은 제자리 카드가 맡는다.
        const liveAsks = live.asks.filter((a) => !C.askedIds?.has(a.askId));
        const sig = liveAsks.map((a) => `${a.askId}:${a.answer != null}:${a.resolved}`).join("|");
        if (sig !== C.liveEls.askSig) {
            C.liveEls.askSig = sig;
            C.liveEls.asksEl.replaceChildren(...liveAsks.map(C.buildAskCard));
            C.liveEls.asksEl.classList.toggle("hidden", !liveAsks.length);
        }

        if (C.pinnedBottom) C.scrollToBottom(false);
        C.updateJump();
        C.fitBubbleRadius(C.liveEls.bubble);
    }

    function applySync() {
        const c = state.currentConv();
        if (!c?.live) return;
        // 스트리밍이 렌더 이후 이벤트로 시작된 경우: 라이브 블록을 여기서 마운트
        // 그룹 대화방에서 다음 에이전트가 이어 받으면 라이브가 새것으로 바뀐다. 블록을 새로 붙인다.
        if (C.liveEls && C.liveEls.live !== c.live) {
            C.liveEls.root.remove();
            C.liveEls = null;
        }
        if (!C.liveEls) {
            mountLive(c.live);
            return;
        }
        syncLive(c.live);
    }

    function requestSync() {
        if (C.rafPending) return;
        C.rafPending = true;
        let flushed = false;
        const run = () => {
            if (flushed) return;
            flushed = true;
            C.rafPending = false;
            applySync();
        };
        // rAF 배치 기본. 숨김 탭 등 rAF 억제 환경에서는 타이머 폴백이 플러시한다.
        requestAnimationFrame(run);
        setTimeout(run, 120);
    }

    // 봇 스레드는 항상 존재한다(봇 선택 시 자동 생성). 새로 만들지 않는다.
    function currentThreadId() {
        return state.state.currentId || null;
    }

    // 서버 기록과 짝을 맞출 메시지 id. randomUUID는 보안 컨텍스트(HTTPS/localhost)에서만 있어
    // 내부망 HTTP 접속에서는 getRandomValues로 만든다.
    function newClientId() {
        if (window.crypto?.randomUUID) return window.crypto.randomUUID();
        const bytes = new Uint8Array(16);
        window.crypto.getRandomValues(bytes);
        return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
    }

    function buildPendingStatus(p) {
        return T.h("div", { class: "msg-pending-status" }, [
            T.h("span", { class: "msg-pending-label", text: t("pendingUntilModel") }),
            T.h("button", { type: "button", class: "msg-pending-btn", text: t("edit"), onclick: () => C.editPending(p.id) }),
            T.h("button", { type: "button", class: "msg-pending-btn", text: t("cancel"), onclick: () => void C.cancelPending(p.id) }),
        ]);
    }

    function buildPendingRow(p) {
        const el = C.buildUserMessage(p.text, null, !p.sent, p.attachments, p.at);
        el.dataset.pending = p.id;
        // 아직 모델이 읽지 않은 메시지: 흐리게 두고 수정과 취소를 붙인다.
        if (p.sent && !p.delivered) {
            el.classList.add("pending-queued");
            el.querySelector(".msg-user-stack")?.append(buildPendingStatus(p));
        }
        C.watchBubble(el.querySelector(".bubble"));
        return el;
    }

    // 수정 = 대기 메시지를 취소하고 그 내용을 컴포저로 가져온다. 수정하는 동안 모델이 원본을 읽어 버리는 일이 없다.
    // 저장하면 새 메시지로 다시 보내진다(새 id로 대기열에 들어간다).
    async function editPending(id) {
        const convId = currentThreadId();
        if (!convId) return;
        const p = state.conv(convId)?.pending.find((x) => x.id === id);
        if (!p) return;
        try {
            await T.api.cancelPendingMessage(convId, id);
        } catch (err) {
            if (err?.status === 409 && err.payload?.error === "already_delivered") {
                T.toast.show("info", t("alreadyDelivered"));
                T.state.applyPendingDelivered({ conversationId: convId, ids: [id] });
                T.state.touchTurns(convId);
                return;
            }
            T.toast.show("error", T.api.errorText(err, t("pendingActionFailed")));
            return;
        }
        T.state.applyPendingChanged({ conversationId: convId, action: "cancel", id });
        T.composer.startEdit({ conversationId: convId, id, text: p.text, attachments: p.attachments || [] });
    }

    async function cancelPending(id) {
        const convId = currentThreadId();
        if (!convId) return;
        try {
            await T.api.cancelPendingMessage(convId, id);
            T.state.applyPendingChanged({ conversationId: convId, action: "cancel", id });
        } catch (err) {
            if (err?.status === 409 && err.payload?.error === "already_delivered") {
                T.toast.show("info", t("alreadyDelivered"));
                T.state.applyPendingDelivered({ conversationId: convId, ids: [id] });
                T.state.touchTurns(convId);
                return;
            }
            T.toast.show("error", T.api.errorText(err, t("pendingActionFailed")));
        }
    }

    function pendingRow(id) {
        return [...thread.querySelectorAll(".msg-row[data-pending]")].find((el) => el.dataset.pending === id) || null;
    }

    // 컴포저/재생성 공용 진입. attachments: [{id, objUrl}]
    async function submitMessage(payload) {
        const text = (payload?.text ? String(payload.text) : "").trim();
        const atts = payload?.attachments || [];
        if (!text && !atts.length) return false;

        const convId = currentThreadId();
        if (!convId) {
            T.toast.show("error", t("selectBotFirst"));
            return false;
        }
        const c = state.conv(convId);
        // 예전 구간을 보다가 메시지를 보내면 최신 창으로 돌아간다. 안 그러면 라이브 답변이
        // 옛 창 아래에 붙어 최신 대화를 놓친다.
        if (c.turnsNewer > 0 && T.state.loadLatestWindow) void T.state.loadLatestWindow(convId);

        // 서버 기록에 같은 id의 메시지가 나타날 때까지 이 버블을 유지한다(state/live.js reconcilePending).
        const pend = { id: newClientId(), text, attachments: atts, at: new Date().toISOString(), sent: false };
        c.pending.push(pend);

        // 빈 스레드 첫 진입이면 안내줄을 치운다
        thread.querySelector(".thread-intro")?.remove();
        // 낙관적 버블은 다른 대기 버블 뒤, 라이브 블록 앞에 둔다(다시 그릴 때의 순서와 같게).
        const liveRoot = C.liveEls?.root?.parentElement === thread ? C.liveEls.root : null;
        thread.insertBefore(buildPendingRow(pend), liveRoot);
        C.refreshHeader();
        C.scrollToBottom(false);

        try {
            // 서버가 접수한 id가 다를 수 있다. 이 버블을 서버 id로 맞춰야 대기 목록, 취소, 수정이 같은 것을 본다.
            const sent = await T.api.sendMessage(convId, text, atts.map((a) => a.id).filter(Boolean), pend.id);
            const oldId = pend.id;
            if (sent?.id && String(sent.id) !== pend.id) pend.id = String(sent.id);
            pend.sent = true;
            // 컴포저가 전송 후 미리보기 주소(objUrl)를 해제한다. 버블은 업로드된 파일 주소로 그린다.
            pend.attachments = atts.map(({ objUrl: _objUrl, ...rest }) => rest);
            const old = pendingRow(oldId) || pendingRow(pend.id);
            if (old) old.replaceWith(buildPendingRow(pend));
            return true;
        } catch (err) {
            // 롤백: 낙관적 항목 제거 + 입력 복원은 컴포저가 처리
            const i = c.pending.indexOf(pend);
            if (i > -1) c.pending.splice(i, 1);
            if (state.state.currentId === convId) pendingRow(pend.id)?.remove();
            const notConfigured = err?.status === 409 && err.payload?.error === "not_configured";
            T.toast.show("error", notConfigured ? T.api.errorDetail(err) : T.api.errorText(err, t("sendFailed")));
            // 키, 로그인, 모델은 모두 모델과 프로바이더 탭에서 고친다.
            if (notConfigured) T.app?.openSettings?.("model");
            return false;
        }
    }

    C.renderConversation = renderConversation;
    C.renderOlderTurns = renderOlderTurns;
    C.revealIndex = revealIndex;
    C.revealTurnMessage = revealTurnMessage;
    C.applySync = applySync;
    C.requestSync = requestSync;
    C.submitMessage = submitMessage;
    C.editPending = editPending;
    C.cancelPending = cancelPending;
})(window.Taby);
