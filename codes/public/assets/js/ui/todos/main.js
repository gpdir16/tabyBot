/* tabyBot 웹 클라이언트: 할 일 목록 열기/닫기와 이벤트 구독. 할 일의 세부사항·일정·담당은 창이다(detail.js). */
((T) => {
    "use strict";

    T.todosCtx ??= {};
    const C = T.todosCtx;
    const { state } = T;
    const t = (k, v) => T.i18n.t(k, v);
    const page = document.getElementById("todosPage");

    let pendingDeepId = null; // 예전 주소 /t/<id>로 들어왔는데 목록에서 아직 확인하지 못한 할 일

    /* ── 열기/닫기 ─────────────────────────────────────────── */
    // 주소로 들어온 할 일이 목록에서 확인됐다: 그 창을 열고 행으로 스크롤한다.
    function openDeepLinkTarget(id) {
        pendingDeepId = null;
        C.scrollToRow = { id, until: Date.now() + 1200 };
        C.openDetail(id);
    }

    // 목록을 새로 받아 주소로 들어온 할 일을 확인한다. 없어졌으면 알린다.
    async function resolveDeepLink(id) {
        const ok = await C.refresh().catch(() => false);
        if (pendingDeepId !== id) return;
        if (C.item(id)) {
            openDeepLinkTarget(id);
            return;
        }
        if (!ok) return;
        pendingDeepId = null;
        C.toastGone(id);
    }

    // 할 일 목록을 그린다. 스페이스를 바꾸는 일은 ui/spaces가 한다.
    // o: { id(그 할 일의 창도 연다) }. 예전 주소 /t/<id>는 그 창을 연다.
    // 선택 표시만 바꾸다. 목록 데이터가 바뀐 것이 아니므로 다시 그리지 않는다(스크롤과 펼친 상태 보존).
    function markTodo(id) {
        C.marking = true;
        state.setCurrentTodo(id);
        C.marking = false;
    }

    function open(opt) {
        const o = opt || {};
        T.sidebar?.showChat?.();
        page.setAttribute("aria-label", t("todos"));
        markTodo("list");
        pendingDeepId = o.id && !C.item(o.id) ? o.id : null;
        // 다른 스페이스에 있는 동안 바뀐 것이 없으면 다시 그리지 않는다(스크롤과 펼친 상태 보존).
        if (!C.built || C.stale || o.id) {
            C.build();
            const scroller = page.parentElement;
            if (scroller) scroller.scrollTop = o.id ? 0 : C.lastScrollTop;
        }
        if (!o.id && !T.windows.isMobile()) page.focus({ preventScroll: true });
        if (o.id && !pendingDeepId) openDeepLinkTarget(o.id);
        if (pendingDeepId) void resolveDeepLink(pendingDeepId);
        else if (!C.items().length && !C.suggestions().length && !C.loading) C.refresh();
    }

    // 목록을 내린다(지우지 않는다). 고친 할 일은 저장 요청으로 남기고, 스크롤 위치만 기억해 둔다.
    // 열린 할 일 창들은 그대로 살아 있어서 돌아오면 그 자리에 그대로 있다.
    function hide() {
        C.lastScrollTop = page.parentElement?.scrollTop ?? 0;
        pendingDeepId = null;
        C.handPopFor = null;
        C.scrollToRow = null;
        // setCurrentTodo(null)은 목록 데이터 변화가 아니라 선택 표시 해제다.
        markTodo(null);
        flushDrafts();
        if (page.contains(document.activeElement)) document.activeElement.blur();
    }

    // 처음 보는 에이전트 제안이 생겼는데 할 일 화면이 닫혀 있으면 경고창으로 알린다.
    function notifyNewSuggestions(current) {
        if (!C.seenSugIds || C.isOpen()) return;
        const fresh = current.filter((row) => !C.seenSugIds.has(row.id));
        if (!fresh.length) return;
        const name = fresh[0].agentName || "";
        T.notices.alert({
            key: "todo-suggestion",
            title: t("todos"),
            text: name ? t("todosNewSuggest", { name }) : t("todosNewSuggestAnon"),
            actions: [
                {
                    label: t("open"),
                    run() {
                        T.spaces.go("todos");
                    },
                },
            ],
        });
    }

    // 서버에서 목록을 새로 받았을 때, 주소로 들어온 할 일이 있는지/사라졌는지 확인한다.
    function settlePendingDeepLink() {
        const id = pendingDeepId;
        if (C.item(id)) {
            openDeepLinkTarget(id);
            return;
        }
        pendingDeepId = null;
        C.toastGone(id);
    }

    // 할 일 데이터가 바뀌었을 때(freshData === true는 서버에서 새로 받은 것).
    // 할 일 창들은 목록이 내려가 있어도 열려 있을 수 있으므로 늘 맞춘다.
    function onTodosChanged(freshData) {
        const current = C.suggestions();
        notifyNewSuggestions(current);
        C.seenSugIds = new Set(current.map((row) => row.id));
        if (pendingDeepId && freshData === true) settlePendingDeepLink();
        C.syncWindows(freshData);
        C.rebuild();
    }

    // 열린 할 일 창들에서 고친 것을 저장 요청으로 남긴다(응답은 기다리지 않는다).
    function flushDrafts() {
        for (const ed of C.eds.values()) {
            if (!ed.draft) continue;
            C.pullFields(ed);
            const parsed = C.draftToPatch(ed.draft);
            if (parsed.error || !Object.keys(parsed.body).length) continue;
            try {
                const headers = { "Content-Type": "application/json" };
                const tk = localStorage.getItem("tabybot.web.token");
                if (tk) headers.Authorization = `Bearer ${tk}`;
                fetch(`/api/todos/${encodeURIComponent(ed.id)}`, {
                    method: "PATCH",
                    headers,
                    body: JSON.stringify({ ...parsed.body, baseUpdatedAt: ed.draft.base }),
                    keepalive: true,
                });
            } catch {
                // 저장소를 쓸 수 없는 환경(사생활 보호 모드 등)에서는 저장하지 않고 넘어간다
            }
        }
    }

    /* ── 구독 ──────────────────────────────────────────────── */
    function init() {
        const closeHandPop = () => {
            C.handPopFor = null;
            C.rebuild();
        };
        document.addEventListener("click", (e) => {
            if (C.handPopFor && !e.target.closest?.(".td-hand-wrap")) closeHandPop();
        });
        document.addEventListener("keydown", (e) => {
            if (e.key !== "Escape" || !C.handPopFor || e.defaultPrevented) return;
            e.preventDefault();
            closeHandPop();
        });
        state.on("todos", onTodosChanged);
        // 직접 할 일 스위치(설정)가 바뀌면 서버가 목록도 필터링하므로 다시 받아 그린다.
        state.on("settings", () => {
            if (!C.isOpen()) return;
            C.refresh().catch(() => {
                // 실패해도 다음 이벤트 때 다시 받는다
            });
        });
        // 에이전트가 바뀌면 행의 담당 이름이 달라진다(할 일 창들은 screen.on으로 windows.js가 다시 그린다).
        state.on("bots", () => {
            C.rebuild();
        });
        window.addEventListener("pagehide", flushDrafts);
        const scroller = page.parentElement;
        scroller?.addEventListener("wheel", () => (C.scrollToRow = null), { passive: true });
        scroller?.addEventListener("touchmove", () => (C.scrollToRow = null), { passive: true });
        T.i18n.onChange(() => {
            if (!C.isOpen()) return;
            page.setAttribute("aria-label", t("todos"));
            C.build();
        });
        // 설정에서 시간대를 바꾸면 일정 시각과 오늘, 내일 구분을 다시 그린다.
        T.time.onChange(() => {
            C.rebuild();
        });
    }

    function describeDue(msg) {
        const parts = [String(msg?.title || "")];
        const w = C.whenLabel({
            status: "open",
            kind: msg?.kind,
            cron: msg?.cron,
            every: msg?.every,
            at: msg?.at,
            timezone: msg?.timezone,
        });
        if (w) parts.push(w);
        return parts.filter(Boolean).join(", ").slice(0, 180);
    }

    T.todosUI = {
        init,
        open,
        hide,
        park: hide,
        isOpen: C.isOpen,
        addFromComposer: C.addFromComposer,
        describeDue,
    };
})(window.Taby);
