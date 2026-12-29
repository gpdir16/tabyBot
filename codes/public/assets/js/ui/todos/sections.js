((T) => {
    "use strict";

    T.todosCtx ??= {};
    const C = T.todosCtx;
    const { state } = T;
    const t = (k, v) => T.i18n.t(k, v);
    const page = document.getElementById("todosPage");

    let recoveredDismissed = false;

    C.focusRowId = null;

    C.scrollToRow = null;

    C.lastScrollTop = 0;

    function doneToggleEl(doneItems, doneKey) {
        const frag = document.createDocumentFragment();
        const open = C.doneOpen[doneKey];
        const btn = T.h("button", { type: "button", class: `td-done-btn${open ? " open" : ""}`, "aria-expanded": String(open) }, [
            T.icon("chevron", "icon-sm"),
            T.h("span", { text: t("todosCompleted", { n: doneItems.length }) }),
        ]);
        btn.addEventListener("click", () => {
            C.doneOpen[doneKey] = !C.doneOpen[doneKey];
            build();
        });
        frag.append(btn);
        if (open) {
            const card = T.h("div", { class: "td-card td-done-card", role: "list" });
            for (const item of doneItems) card.append(C.rowEl(item, true));
            frag.append(card);
        }
        return frag;
    }

    function sectionEl(title, openItems, doneItems, emptyKey, doneKey) {
        const sec = T.h("section", { class: "td-sec" }, [
            T.h("div", { class: "td-sec-head" }, [
                T.h("h2", { class: "td-sec-title", text: title }),
                openItems.length ? T.h("span", { class: "td-sec-count", text: String(openItems.length) }) : null,
            ]),
        ]);
        if (!openItems.length && !doneItems.length) {
            sec.append(T.h("div", { class: "td-empty", text: t(emptyKey) }));
            return sec;
        }
        if (openItems.length) {
            const card = T.h("div", { class: "td-card", role: "list" });
            for (const item of openItems) card.append(C.rowEl(item, false));
            sec.append(card);
        }
        if (doneItems.length) sec.append(doneToggleEl(doneItems, doneKey));
        return sec;
    }

    const AGENT_OPEN_KEY = "tabybot.todos.agentOpenCollapsed";

    let agentOpenCollapsed = null;

    function agentOpenCollapsedValue() {
        if (agentOpenCollapsed === null) {
            try {
                agentOpenCollapsed = localStorage.getItem(AGENT_OPEN_KEY) === "1";
            } catch {
                agentOpenCollapsed = false;
            }
        }
        return agentOpenCollapsed;
    }

    function agentsSectionEl(agentOpen, agentDone, jobsOpen, jobsDone) {
        const total = agentOpen.length + jobsOpen.length;
        const sec = T.h("section", { class: "td-sec" }, [
            T.h("div", { class: "td-sec-head" }, [
                T.h("h2", { class: "td-sec-title", text: t("todosAgents") }),
                total ? T.h("span", { class: "td-sec-count", text: String(total) }) : null,
            ]),
        ]);
        if (!total && !agentDone.length && !jobsDone.length) {
            sec.append(T.h("div", { class: "td-empty", text: t("todosEmptyAgents") }));
            return sec;
        }
        if (agentOpen.length) {
            const collapsed = agentOpenCollapsedValue();
            const head = T.h(
                "button",
                { type: "button", class: `td-done-btn td-sub-head${collapsed ? "" : " open"}`, "aria-expanded": String(!collapsed) },
                [T.icon("chevron", "icon-sm"), T.h("span", { text: `${t("todosAgent")} (${agentOpen.length})` })],
            );
            head.addEventListener("click", () => {
                agentOpenCollapsed = !collapsed;
                try {
                    localStorage.setItem(AGENT_OPEN_KEY, agentOpenCollapsed ? "1" : "0");
                } catch {
                    // 저장소를 쓸 수 없는 환경(사생활 보호 모드 등)에서는 저장하지 않고 넘어간다
                }
                build();
            });
            sec.append(head);
            if (!collapsed) {
                const card = T.h("div", { class: "td-card", role: "list" });
                for (const item of agentOpen) card.append(C.rowEl(item, false));
                sec.append(card);
            }
        }
        if (jobsOpen.length) {
            if (agentOpen.length) sec.append(T.h("div", { class: "td-sub-label", text: t("todosJobs") }));
            const card = T.h("div", { class: "td-card", role: "list" });
            for (const item of jobsOpen) card.append(C.rowEl(item, false));
            sec.append(card);
        }
        if (agentDone.length) sec.append(doneToggleEl(agentDone, "agent"));
        if (jobsDone.length) sec.append(doneToggleEl(jobsDone, "jobs"));
        return sec;
    }

    const FOCUSABLE_SELECTOR = ".td-check,.td-done-btn,.td-handoff,.td-hand-item,.td-chip,.btn";

    function captureFocus() {
        const active = document.activeElement;
        let focus = null;
        if (active && page.contains(active)) {
            const host = active.closest?.(".td-row,.td-sug");
            const cls = [...(active.classList || [])].find((c) => FOCUSABLE_SELECTOR.includes(`.${c}`));
            if (cls && host?.dataset?.id) {
                const peers = [...host.querySelectorAll(`.${cls}`)];
                focus = {
                    rid: host.dataset.id,
                    sel: host.classList.contains("td-sug") ? ".td-sug" : ".td-row",
                    cls,
                    i: Math.max(0, peers.indexOf(active)),
                };
            }
        }
        const rowFocus = !focus && active && page.contains(active) && active.matches?.(".td-row[data-id]") ? active.dataset.id : null;
        const doneBtnFocus =
            !focus && !rowFocus && active?.matches?.(".td-done-btn") ? [...page.querySelectorAll(".td-done-btn")].indexOf(active) : -1;
        return { focus, rowFocus, doneBtnFocus };
    }

    function groupItems(all) {
        const doneDesc = (a, b) => String(b.lastDoneAt || b.createdAt || "").localeCompare(String(a.lastDoneAt || a.createdAt || ""));
        const open = (row) => row.status === "open";
        const done = (row) => row.status === "done";
        const mine = (row) => !C.isJob(row);
        return {
            mineOpen: all.filter((row) => open(row) && mine(row)),
            jobsOpen: all.filter((row) => open(row) && C.isJob(row)),
            mineDone: all.filter((row) => done(row) && mine(row)).sort(doneDesc),
            jobsDone: all.filter((row) => done(row) && C.isJob(row)).sort(doneDesc),
        };
    }

    const VIEW_KEY = "tabybot.todos.view";
    const OWNER_KEY = "tabybot.todos.ownerFilter";
    let view = "list";
    let ownerFilter = "mine";
    C.loadPrefs = () => {
        try {
            view = localStorage.getItem(VIEW_KEY) === "calendar" ? "calendar" : "list";
            const savedOwner = localStorage.getItem(OWNER_KEY);
            ownerFilter = savedOwner === "mine" || savedOwner === "agents" ? savedOwner : "mine";
        } catch {
            view = "list";
            ownerFilter = "mine";
        }
    };

    function effectiveOwner() {
        return state.state.settings?.userTodosEnabled === false ? "agents" : ownerFilter;
    }

    function applyOwnerFilter(all) {
        const owner = effectiveOwner();
        if (owner === "mine") return all.filter((row) => !C.isJob(row));
        if (owner === "agents") return all.filter((row) => C.isJob(row));
        return all;
    }

    function segBtn(label, active, onClick) {
        const b = T.h("button", { type: "button", class: `td-seg-btn${active ? " on" : ""}`, "aria-pressed": String(active), text: label });
        b.addEventListener("click", onClick);
        return b;
    }

    function saveSeg(key, value) {
        try {
            localStorage.setItem(key, value);
        } catch {
            // 저장소를 쓸 수 없는 환경에서는 저장하지 않는다
        }
        build();
    }

    function toolbarEl() {
        const viewSeg = T.h("div", { class: "td-seg", role: "group", "aria-label": t("todosView") }, [
            segBtn(t("todosViewList"), view === "list", () => {
                view = "list";
                saveSeg(VIEW_KEY, view);
            }),
            segBtn(t("todosViewCalendar"), view === "calendar", () => {
                view = "calendar";
                saveSeg(VIEW_KEY, view);
            }),
        ]);
        const ownerSeg = T.h("div", { class: "td-seg", role: "group", "aria-label": t("todosOwner") }, [
            segBtn(t("todosUser"), ownerFilter === "mine", () => setOwner("mine")),
            segBtn(t("todosAgents"), ownerFilter === "agents", () => setOwner("agents")),
        ]);
        const userTodosOn = state.state.settings?.userTodosEnabled !== false;
        return T.h("div", { class: "td-toolbar" }, [userTodosOn ? ownerSeg : T.h("span"), viewSeg]);
    }

    function setOwner(next) {
        ownerFilter = next;
        saveSeg(OWNER_KEY, next);
    }

    function loadFailedEl() {
        const retryBtn = T.h("button", { type: "button", class: "btn", text: t("retry") });
        retryBtn.addEventListener("click", () => {
            retryBtn.disabled = true;
            C.refresh().catch(() => {
                /* 실패해도 다음 이벤트나 재접속 때 다시 받는다 */
            });
        });
        return T.h("div", { class: "td-loadfail" }, [T.h("div", { class: "td-empty", text: t("todosLoadFailed") }), retryBtn]);
    }

    function recoveredBannerEl(rec) {
        const x = T.h("button", { type: "button", class: "td-recovered-x", text: "×", "aria-label": t("todosDismiss") });
        x.addEventListener("click", () => {
            recoveredDismissed = true;
            build();
        });
        return T.h("div", { class: "td-recovered" }, [
            T.h("div", { class: "td-recovered-msg", text: t("todosStoreRecovered", { file: rec.backup || "todos.json.bak" }) }),
            x,
        ]);
    }

    function wrapChildrenFor(all) {
        if (state.state.todosFailed && !all.length) return [loadFailedEl()];
        const groups = groupItems(all);
        const pending = C.suggestions();
        const owner = effectiveOwner();
        const secUser = owner === "agents" ? null : sectionEl(t("todosUser"), groups.mineOpen, groups.mineDone, "todosEmptyUser", "user");
        const secAgents = owner === "mine" ? null : agentsSectionEl([], [], groups.jobsOpen, groups.jobsDone);
        const secSug = C.suggestionsEl(pending);
        return pending.length ? [secSug, secUser, secAgents].filter(Boolean) : [secUser, secAgents, secSug].filter(Boolean);
    }

    function restoreFieldFocus(focus) {
        const host = page.querySelector(`${focus.sel}[data-id="${focus.rid}"]`);
        host?.querySelectorAll(`.${focus.cls}`)[focus.i]?.focus({ preventScroll: true });
    }

    function focusRow(id) {
        const el = page.querySelector(`.td-row[data-id="${id}"]`);
        if (!el) return;
        const app = document.getElementById("app");
        const left = app.scrollLeft;
        el.scrollIntoView({ block: "nearest" });
        app.scrollLeft = left;
        el.focus({ preventScroll: true });
    }

    function restoreFocus({ focus, rowFocus, doneBtnFocus }) {
        if (focus) restoreFieldFocus(focus);
        const targetRow = C.focusRowId || rowFocus;
        C.focusRowId = null;
        if (targetRow) focusRow(targetRow);
        else if (doneBtnFocus >= 0) page.querySelectorAll(".td-done-btn")[doneBtnFocus]?.focus({ preventScroll: true });
    }

    function applyScrollToRow() {
        if (!C.scrollToRow) return;
        const el = C.scrollToRow.id ? page.querySelector(`.td-row[data-id="${C.scrollToRow.id}"]`) : null;
        const scroller = page.parentElement;
        const r = el?.getBoundingClientRect();
        const s = scroller?.getBoundingClientRect();
        const visible = r && s && r.top >= s.top && r.bottom <= s.bottom;
        if (el && !visible) el.scrollIntoView({ block: "nearest" });
        if (!el || visible || Date.now() > C.scrollToRow.until) C.scrollToRow = null;
    }

    function build() {
        if (!page) return;
        C.built = true;
        C.stale = false;
        if (C.handPopFor && !C.item(C.handPopFor)) C.handPopFor = null;

        const focusSnapshot = captureFocus();
        page.replaceChildren();

        const all = applyOwnerFilter(C.items());
        if (view === "calendar" && T.todosCalendar) {
            const calWrap = T.h("div", { class: "td-wrap td-cal-wrap" });
            T.todosCalendar.render(calWrap, all);
            page.append(toolbarEl(), calWrap);
        } else {
            const wrapChildren = wrapChildrenFor(all);
            const rec = state.state.todosRecovered;
            if (rec && !recoveredDismissed) wrapChildren.unshift(recoveredBannerEl(rec));
            page.append(toolbarEl(), T.h("div", { class: "td-wrap" }, wrapChildren));
        }

        restoreFocus(focusSnapshot);
        applyScrollToRow();
    }

    C.build = build;
})(window.Taby);
