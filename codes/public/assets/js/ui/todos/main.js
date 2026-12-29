((T) => {
    "use strict";

    T.todosCtx ??= {};
    const C = T.todosCtx;
    const { state } = T;
    const t = (k, v) => T.i18n.t(k, v);
    const page = document.getElementById("todosPage");

    let pendingDeepId = null;

    function openDeepLinkTarget(id) {
        pendingDeepId = null;
        C.scrollToRow = { id, until: Date.now() + 1200 };
        C.openDetail(id);
    }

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

    function hide() {
        C.lastScrollTop = page.parentElement?.scrollTop ?? 0;
        pendingDeepId = null;
        C.handPopFor = null;
        C.scrollToRow = null;
        markTodo(null);
        flushDrafts();
        if (page.contains(document.activeElement)) document.activeElement.blur();
    }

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

    function settlePendingDeepLink() {
        const id = pendingDeepId;
        if (C.item(id)) {
            openDeepLinkTarget(id);
            return;
        }
        pendingDeepId = null;
        C.toastGone(id);
    }

    function onTodosChanged(freshData) {
        const current = C.suggestions();
        notifyNewSuggestions(current);
        C.seenSugIds = new Set(current.map((row) => row.id));
        if (pendingDeepId && freshData === true) settlePendingDeepLink();
        C.syncWindows(freshData);
        C.rebuild();
    }

    function flushDrafts() {
        for (const ed of C.eds.values()) {
            if (!ed.draft) continue;
            C.pullFields(ed);
            const parsed = C.draftToPatch(ed.draft);
            if (parsed.error || !Object.keys(parsed.body).length) continue;
            const payload = { ...parsed.body, baseUpdatedAt: ed.draft.base };
            if (T.transport?.isActive()) {
                void T.api.updateTodo(ed.id, payload).catch(() => {
                    /* 화면을 떠나는 중이라 실패는 다음 편집에서 다시 저장된다 */
                });
                continue;
            }
            try {
                const headers = { "Content-Type": "application/json" };
                const tk = localStorage.getItem("tabybot.web.token");
                if (tk) headers.Authorization = `Bearer ${tk}`;
                fetch(`/api/todos/${encodeURIComponent(ed.id)}`, {
                    method: "PATCH",
                    headers,
                    body: JSON.stringify(payload),
                    keepalive: true,
                });
            } catch {
                // 저장소를 쓸 수 없는 환경(사생활 보호 모드 등)에서는 저장하지 않고 넘어간다
            }
        }
    }

    function init() {
        C.loadPrefs?.();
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
        state.on("settings", () => {
            if (!C.isOpen()) return;
            C.refresh().catch(() => {
                // 실패해도 다음 이벤트 때 다시 받는다
            });
        });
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
        reloadPrefs: () => {
            C.loadPrefs?.();
            if (C.isOpen()) C.rebuild();
        },
        preload: () => {
            page.setAttribute("aria-label", t("todos"));
            C.build();
        },
    };
})(window.Taby);
