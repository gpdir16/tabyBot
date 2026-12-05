/* tabyBot 웹 클라이언트: 할 일 상세, 일정, 담당 창. 같은 할 일의 창은 초안 하나를 나눠 쓴다. */
((T) => {
    "use strict";

    T.todosCtx ??= {};
    const C = T.todosCtx;
    const { state } = T;
    const t = (k, v) => T.i18n.t(k, v);
    const page = document.getElementById("todosPage");

    const KINDS = ["t", "t.when", "t.who"];
    const isTodoWin = (w) => KINDS.includes(w.kind);

    function todoWins(id) {
        return T.windows.list().filter((w) => isTodoWin(w) && (id == null || w.arg === id));
    }

    function markOpen() {
        for (const row of page.querySelectorAll(".td-row[data-id]")) row.classList.toggle("is-open", !!T.windows.get(`t:${row.dataset.id}`));
    }

    function openDetail(id) {
        const win = T.windows.open(`t:${id}`);
        if (!win) return;
        markOpen();
        if (T.windows.isMobile()) return;
        const input = win.body?.querySelector(".td-edit-title");
        if (!input) return;
        input.focus({ preventScroll: true });
        input.selectionStart = input.selectionEnd = input.value.length;
    }

    function redrawTodo(id) {
        C.pullFields(C.eds.get(id));
        T.windows.refresh((w) => isTodoWin(w) && w.arg === id, { force: true });
    }

    function syncWindows(fresh) {
        for (const id of new Set(todoWins().map((w) => w.arg))) {
            const item = C.item(id);
            const ed = C.eds.get(id);
            if (!item) {
                if (fresh === true) {
                    C.eds.delete(id);
                    C.toastGone(id);
                }
                continue;
            }
            if (!ed?.draft) continue;
            C.pullFields(ed);
            if (C.rebaseDraft(ed.draft, item)) T.toast.show("info", t("todosExternChanged"));
        }
        T.windows.refresh(isTodoWin);
    }

    function redraw() {
        C.rebuild();
        T.windows.refresh(isTodoWin, { force: true });
    }

    function afterClose(id) {
        markOpen();
        if (todoWins(id).length) {
            redrawTodo(id);
            return;
        }
        const ed = C.eds.get(id);
        if (!ed) return;
        if (!C.item(id) || !ed.draft) {
            C.eds.delete(id);
            return;
        }
        void C.commitDraft(ed).then((ok) => {
            if (ok && !todoWins(id).length) C.eds.delete(id);
        });
    }

    function canAssign(item) {
        if (!item || item.status === "done") return false;
        const offers = (item.offers || []).filter((o) => o.agentId !== item.assigneeId);
        const bots = (state.state.bots || []).filter((b) => b.id !== item.assigneeId);
        return !!(item.assigneeId || offers.length || bots.length);
    }

    function navRow(label, value, onclick) {
        return T.h("button", { type: "button", class: "set-row nav-row", onclick }, [
            T.h("span", { class: "set-label", text: label }),
            T.h("span", { class: "nav-val", text: value }),
            T.icon("chevron", "nav-chev"),
        ]);
    }

    /* ── 세부사항 창 ─────────────────────────────────────────── */
    function detailScreen(id) {
        if (!C.item(id)) return null;
        queueMicrotask(markOpen);
        return {
            cls: "td-view",
            on: ["bots"],
            title: () => t("todosDetails"),
            gone: () => !C.item(id),
            build(body, win) {
                const item = C.item(id);
                if (!item) return;
                const ed = C.edFor(id);
                const d = C.draftOf(ed);
                const wait = C.waitNote(item);
                if (wait) body.append(wait);
                body.append(T.h("div", { class: "set-group td-title-group" }, [C.titleHead(item, ed, win)]));
                const prompt = C.promptEl(item, ed);
                if (prompt) body.append(T.h("div", { class: "set-group td-prompt-group" }, [prompt]));
                if (item.status !== "done") body.append(navRow(t("todosSchedule"), C.modeLabel(d), () => win.open(`t.when:${id}`)));
                if (canAssign(item)) {
                    const who = item.executor?.name || (item.assigneeId ? t("todosAssigneeRemoved") : t("todosMine"));
                    body.append(navRow(t("todosAssignee"), who, () => win.open(`t.who:${id}`)));
                }
                const offers = C.offersEl(item);
                if (offers) body.append(T.h("div", { class: "set-group td-offers-group" }, [offers]));
                for (const b of [C.runBtn(item), C.deleteBtn(item, win)]) if (b) body.append(T.h("div", { class: "set-group td-act-group" }, [b]));
            },
            beforeClose() {
                if (!C.item(id)) return true;
                return C.commitDraft(C.edFor(id));
            },
            onClose: () => afterClose(id),
        };
    }

    /* ── 일정 창 ─────────────────────────────────────────────── */
    function whenScreen(id) {
        const editable = () => {
            const item = C.item(id);
            return !!item && item.status !== "done";
        };
        if (!editable()) return null;
        return {
            cls: "td-view",
            title: () => t("todosSchedule"),
            gone: () => !editable(),
            build(body, win) {
                body.append(C.whenEditor(C.edFor(id), win));
            },
            beforeClose() {
                if (!C.item(id)) return true;
                const ed = C.edFor(id);
                C.pullFields(ed);
                return T.windows.get(`t:${id}`) ? true : C.commitDraft(ed);
            },
            onClose: () => afterClose(id),
        };
    }

    /* ── 담당 창 ─────────────────────────────────────────────── */
    function whoList(item, win) {
        const row = (name, color, on, reason, apply, toastMsg) =>
            T.h(
                "button",
                {
                    type: "button",
                    class: `td-hand-item${on ? " on" : ""}`,
                    "aria-pressed": String(on),
                    onclick() {
                        if (!on) void C.assignFor(item, apply, toastMsg);
                        void win.close({ force: true });
                    },
                },
                [
                    color ? C.dotEl(color) : null,
                    T.h("span", { class: "td-offer-main" }, [
                        T.h("span", { class: "td-offer-name", text: name }),
                        reason ? T.h("span", { class: "td-offer-reason", text: reason }) : null,
                    ]),
                ],
            );
        const offers = (item.offers || []).filter((o) => o.agentId !== item.assigneeId);
        const bots = (state.state.bots || []).filter((b) => b.id !== item.assigneeId);
        const list = T.h("div", { class: "td-hand-pop", role: "listbox", "aria-label": t("todosAssignLabel") });
        const now = item.executor || (item.assigneeId ? { id: item.assigneeId, name: t("todosAssigneeRemoved"), color: "#8e8e93" } : null);
        if (!C.isJob(item)) list.append(row(t("todosMine"), null, !now, null, C.unassign(item), t("todosMovedDirect")));
        if (now) list.append(row(now.name, now.color || "#8e8e93", true, null, null, null));
        for (const o of offers.filter((x) => x.agentId !== now?.id)) {
            list.append(
                row(o.name, o.color, false, o.reason || t("todosOffersLabel"), C.assignTo(item, o.agentId), t("todosAssignedTo", { name: o.name })),
            );
        }
        for (const b of bots.filter((x) => x.id !== now?.id && !offers.some((o) => o.agentId === x.id))) {
            list.append(row(b.name, b.color, false, null, C.assignTo(item, b.id), t("todosAssignedTo", { name: b.name })));
        }
        return list;
    }

    function whoScreen(id) {
        const can = () => canAssign(C.item(id));
        if (!can()) return null;
        return {
            cls: "td-view",
            on: ["bots"],
            title: () => t("todosAssignee"),
            gone: () => !can(),
            build(body, win) {
                body.append(whoList(C.item(id), win));
            },
            onClose: () => afterClose(id),
        };
    }

    T.windows.define("t", (arg) => (arg ? detailScreen(arg) : null));
    T.windows.define("t.when", (arg) => (arg ? whenScreen(arg) : null));
    T.windows.define("t.who", (arg) => (arg ? whoScreen(arg) : null));

    C.openDetail = openDetail;
    C.redrawTodo = redrawTodo;
    C.syncWindows = syncWindows;
    C.redraw = redraw;
})(window.Taby);
