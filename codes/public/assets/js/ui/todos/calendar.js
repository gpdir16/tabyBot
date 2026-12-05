/* tabyBot 웹 클라이언트: 할 일 캘린더 뷰. */
((T) => {
    "use strict";

    T.todosCtx ??= {};
    const C = T.todosCtx;
    const t = (k, v) => T.i18n.t(k, v);

    let cursor = null;

    const pad = (n) => String(n).padStart(2, "0");

    function dayKeyOf(item, zone) {
        const d = C.atDate(item);
        if (!d) return null;
        const p = T.time.parts(d, zone);
        return `${p.y}-${pad(p.m)}-${pad(p.d)}`;
    }

    function titleEl(item) {
        const done = item.status === "done" || item.periodDone;
        const el = T.h("button", { type: "button", class: `td-cal-item${done ? " done" : ""}`, text: String(item.title || "") });
        el.addEventListener("click", (e) => {
            e.stopPropagation();
            C.openDetail(item.id);
        });
        return el;
    }

    function badgeSection(title, rows) {
        if (!rows.length) return null;
        const card = T.h("div", { class: "td-card td-cal-badges", role: "list" });
        for (const item of rows) {
            const el = T.h("button", { type: "button", class: "td-cal-badge" }, [
                T.h("span", { class: "td-cal-badge-title", text: String(item.title || "") }),
                T.h("span", { class: "td-cal-badge-when", text: C.whenLabel(item) || "" }),
            ]);
            el.addEventListener("click", () => C.openDetail(item.id));
            card.append(el);
        }
        return T.h("section", { class: "td-sec" }, [
            T.h("div", { class: "td-sec-head" }, [
                T.h("h2", { class: "td-sec-title", text: title }),
                T.h("span", { class: "td-sec-count", text: String(rows.length) }),
            ]),
            card,
        ]);
    }

    function render(container, items) {
        const zone = C.serverTz();
        const now = T.time.parts(new Date(), zone);
        if (!cursor) cursor = { y: now.y, m: now.m };
        const { y, m } = cursor;

        const atItems = items.filter((row) => row.kind === "at" && row.at);
        const byDay = new Map();
        for (const item of atItems) {
            const key = dayKeyOf(item, zone);
            if (!key) continue;
            if (!byDay.has(key)) byDay.set(key, []);
            byDay.get(key).push(item);
        }

        const first = new Date(Date.UTC(y, m - 1, 1));
        const startOffset = first.getUTCDay(); // 일요일 시작
        const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
        const todayKey = `${now.y}-${pad(now.m)}-${pad(now.d)}`;

        const head = T.h("div", { class: "td-cal-head" }, [
            T.h("button", { type: "button", class: "btn-icon td-cal-nav", "aria-label": t("calPrev"), text: "‹" }),
            T.h("div", { class: "td-cal-title", text: T.time.format(new Date(Date.UTC(y, m - 1, 1, 12)), { year: "numeric", month: "long" }) }),
            T.h("button", { type: "button", class: "btn-icon td-cal-nav", "aria-label": t("calNext"), text: "›" }),
        ]);
        const [prevBtn, , nextBtn] = head.children;
        prevBtn.addEventListener("click", () => {
            cursor = m === 1 ? { y: y - 1, m: 12 } : { y, m: m - 1 };
            C.build();
        });
        nextBtn.addEventListener("click", () => {
            cursor = m === 12 ? { y: y + 1, m: 1 } : { y, m: m + 1 };
            C.build();
        });

        const grid = T.h("div", { class: "td-cal-grid", role: "grid" });
        const weekBase = new Date(Date.UTC(2024, 0, 7)); // 일요일
        for (let w = 0; w < 7; w += 1) {
            const label = T.time.format(new Date(weekBase.getTime() + w * 86400000), { weekday: "short" });
            grid.append(T.h("div", { class: "td-cal-dow", text: label }));
        }
        for (let i = 0; i < startOffset; i += 1) grid.append(T.h("div", { class: "td-cal-cell blank" }));
        for (let d = 1; d <= daysInMonth; d += 1) {
            const key = `${y}-${pad(m)}-${pad(d)}`;
            const dayItems = byDay.get(key) || [];
            const cell = T.h("div", { class: `td-cal-cell${key === todayKey ? " today" : ""}`, role: "gridcell" }, [
                T.h("span", { class: "td-cal-day", text: String(d) }),
            ]);
            for (const item of dayItems.slice(0, 3)) cell.append(titleEl(item));
            if (dayItems.length > 3) cell.append(T.h("span", { class: "td-cal-more", text: `+${dayItems.length - 3}` }));
            grid.append(cell);
        }

        const recurring = items.filter((row) => row.kind === "every" || row.kind === "cron");
        const unscheduled = items.filter((row) => !row.at && row.kind !== "every" && row.kind !== "cron");
        const empty = !items.length ? T.h("div", { class: "td-empty", text: t("todosEmptyCalendar") }) : null;

        container.replaceChildren();
        container.append(head, grid);
        if (empty) container.append(empty);
        const secRec = badgeSection(t("todosRecurring"), recurring);
        if (secRec) container.append(secRec);
        const secUn = badgeSection(t("todosUnscheduled"), unscheduled);
        if (secUn) container.append(secUn);
    }

    T.todosCalendar = { render };
})(window.Taby);
