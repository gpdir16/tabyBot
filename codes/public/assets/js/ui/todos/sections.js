/* tabyBot 웹 클라이언트: 목록 섹션과 화면 빌드. */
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

    // "에이전트" 통합 섹션: 봇에게 맡긴 할 일(접기 가능) + 봇 자동화 잡.
    const AGENT_OPEN_KEY = "tabybot.todos.agentOpenCollapsed";

    let agentOpenCollapsed = false;

    try {
        agentOpenCollapsed = localStorage.getItem(AGENT_OPEN_KEY) === "1";
    } catch {
        // 저장소를 쓸 수 없는 환경(사생활 보호 모드 등)에서는 저장하지 않고 넘어간다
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
            const collapsed = agentOpenCollapsed;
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

    // 다시 그린 뒤 포커스를 되돌릴 수 있게, 목록 안의 어디에 포커스가 있는지 기억해 둔다.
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

    // 항목을 섹션별로 나눈다: 내가 할 일 / 에이전트에게 맡긴 일 / 에이전트 자동화 잡, 각각 열린 것과 끝난 것.
    function groupItems(all) {
        const doneDesc = (a, b) => String(b.lastDoneAt || b.createdAt || "").localeCompare(String(a.lastDoneAt || a.createdAt || ""));
        const open = (row) => row.status === "open";
        const done = (row) => row.status === "done";
        const mine = (row) => !C.isJob(row); // 사용자 할 일 전부. 위임(assigneeId)이 있어도 이 목록에 남긴다.
        return {
            mineOpen: all.filter((row) => open(row) && mine(row)),
            jobsOpen: all.filter((row) => open(row) && C.isJob(row)),
            mineDone: all.filter((row) => done(row) && mine(row)).sort(doneDesc),
            jobsDone: all.filter((row) => done(row) && C.isJob(row)).sort(doneDesc),
        };
    }

    /* ── 뷰(리스트/캘린더)와 소유자 필터 ───────────────────── */
    const VIEW_KEY = "tabybot.todos.view";
    const OWNER_KEY = "tabybot.todos.ownerFilter";
    let view = "list";
    let ownerFilter = "mine";
    try {
        if (localStorage.getItem(VIEW_KEY) === "calendar") view = "calendar";
        const savedOwner = localStorage.getItem(OWNER_KEY);
        if (savedOwner === "mine" || savedOwner === "agents") ownerFilter = savedOwner;
    } catch {
        // 저장소를 쓸 수 없는 환경(사생활 보호 모드 등)에서는 저장하지 않고 넘어간다
    }

    // 실제로 적용할 소유자 필터. 직접 할 일이 꺼져 있으면 자동화만 남으므로 agents로 강제한다
    // (mine인 채로 두면 자동화 섹션까지 숨겨져 빈 화면이 된다).
    function effectiveOwner() {
        return state.state.settings?.userTodosEnabled === false ? "agents" : ownerFilter;
    }

    function applyOwnerFilter(all) {
        const owner = effectiveOwner();
        if (owner === "mine") return all.filter((row) => !C.isJob(row)); // 사용자 할 일(위임 포함)
        if (owner === "agents") return all.filter((row) => C.isJob(row)); // 자동화만
        return all;
    }

    function segBtn(label, active, onClick) {
        const b = T.h("button", { type: "button", class: `td-seg-btn${active ? " on" : ""}`, "aria-pressed": String(active), text: label });
        b.addEventListener("click", onClick);
        return b;
    }

    function toolbarEl() {
        const viewSeg = T.h("div", { class: "td-seg", role: "group", "aria-label": t("todosView") }, [
            segBtn(t("todosViewList"), view === "list", () => {
                view = "list";
                try {
                    localStorage.setItem(VIEW_KEY, view);
                } catch {
                    // 저장소를 쓸 수 없는 환경에서는 저장하지 않는다
                }
                build();
            }),
            segBtn(t("todosViewCalendar"), view === "calendar", () => {
                view = "calendar";
                try {
                    localStorage.setItem(VIEW_KEY, view);
                } catch {
                    // 저장소를 쓸 수 없는 환경에서는 저장하지 않는다
                }
                build();
            }),
        ]);
        const ownerSeg = T.h("div", { class: "td-seg", role: "group", "aria-label": t("todosOwner") }, [
            segBtn(t("todosUser"), ownerFilter === "mine", () => setOwner("mine")),
            segBtn(t("todosAgents"), ownerFilter === "agents", () => setOwner("agents")),
        ]);
        // 직접 할 일이 서버 설정에서 꺼져 있으면 필터는 에이전트만 남아 의미가 없으니 숨긴다.
        const userTodosOn = state.state.settings?.userTodosEnabled !== false;
        return T.h("div", { class: "td-toolbar" }, [userTodosOn ? ownerSeg : T.h("span"), viewSeg]);
    }

    function setOwner(next) {
        ownerFilter = next;
        try {
            localStorage.setItem(OWNER_KEY, next);
        } catch {
            // 저장소를 쓸 수 없는 환경에서는 저장하지 않는다
        }
        build();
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

    // 저장소가 깨져 복구됐음을 알리는 배너.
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
        // 소유자 필터가 걸려 있으면 해당하지 않는 섹션은 빈 안내째로 아예 뺀다.
        // (에이전트만 보기에서 "직접 할 일 없음" 섹션이 남으면 필터가 안 먹힌 것처럼 보인다)
        const secUser = owner === "agents" ? null : sectionEl(t("todosUser"), groups.mineOpen, groups.mineDone, "todosEmptyUser", "user");
        const secAgents = owner === "mine" ? null : agentsSectionEl([], [], groups.jobsOpen, groups.jobsDone);
        const secSug = C.suggestionsEl(pending);
        // 제안이 있으면 맨 위에 둔다.
        return pending.length ? [secSug, secUser, secAgents].filter(Boolean) : [secUser, secAgents, secSug].filter(Boolean);
    }

    function restoreFieldFocus(focus) {
        const host = page.querySelector(`${focus.sel}[data-id="${focus.rid}"]`);
        host?.querySelectorAll(`.${focus.cls}`)[focus.i]?.focus({ preventScroll: true });
    }

    function focusRow(id) {
        const el = page.querySelector(`.td-row[data-id="${id}"]`);
        if (!el) return;
        // 행을 보이게 하되 앱의 가로 스크롤(데스크톱의 창 위치)은 건드리지 않는다.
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

    // 요청받은 행이 화면 밖이면 보이게 스크롤한다. 보이거나 기한이 지나면 요청을 지운다.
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
