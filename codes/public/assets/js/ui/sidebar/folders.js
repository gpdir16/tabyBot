((T) => {
    "use strict";

    T.sidebarCtx ??= {};
    const C = T.sidebarCtx;
    const { state } = T;
    const t = (k, v) => T.i18n.t(k, v);
    const listEl = document.getElementById("botList");
    const tabsEl = document.getElementById("folderTabs");
    const sidebarEl = document.getElementById("sidebar");

    const ACTIVE_TAB_KEY = "tabybot.sidebar.folder.active";
    const COLLAPSED_KEY = "tabybot.sidebar.folder.collapsed";

    function foldersInList() {
        return state.state.settings?.foldersInList === true;
    }

    function activeFolderId() {
        if (foldersInList()) return "";
        const id = C.lsGet(ACTIVE_TAB_KEY) || "";
        return id && (state.state.folders || []).some((f) => f.id === id) ? id : "";
    }

    function setActiveFolder(id, slide = true) {
        const order = ["", ...(state.state.folders || []).map((f) => f.id)];
        const dir = order.indexOf(id || "") - order.indexOf(activeFolderId());
        C.lsSet(ACTIVE_TAB_KEY, id || "");
        C.render(true);
        listEl.style.transition = "";
        listEl.style.transform = "";
        listEl.classList.remove("slide-next", "slide-prev");
        if (!dir || !slide) return;
        void listEl.offsetWidth;
        listEl.classList.add(dir > 0 ? "slide-next" : "slide-prev");
    }

    function folderOf(bot) {
        const f = String(bot?.folder || "");
        return f && (state.state.folders || []).some((x) => x.id === f) ? f : "";
    }

    function allExcludesFoldered() {
        return state.state.settings?.allTabExcludesFoldered === true;
    }

    function collapsedFolders() {
        try {
            const v = JSON.parse(C.lsGet(COLLAPSED_KEY) || "[]");
            return new Set(Array.isArray(v) ? v.map(String) : []);
        } catch {
            return new Set();
        }
    }

    function isFolderCollapsed(id) {
        return collapsedFolders().has(id);
    }

    function toggleFolderCollapsed(id) {
        const set = collapsedFolders();
        if (set.has(id)) set.delete(id);
        else set.add(id);
        const alive = new Set((state.state.folders || []).map((f) => f.id));
        C.lsSet(COLLAPSED_KEY, JSON.stringify([...set].filter((x) => alive.has(x))));
        C.render(true);
    }

    function buildFolderHeader(folder, bots) {
        const collapsed = isFolderCollapsed(folder.id);
        const unread = collapsed ? bots.filter((b) => C.unreadOf(b)).length : 0;
        const row = T.h(
            "div",
            {
                class: `sb-group${collapsed ? " collapsed" : ""}`,
                role: "button",
                tabindex: "0",
                "aria-expanded": String(!collapsed),
                dataset: { folder: folder.id },
            },
            [
                T.icon("folder", "sb-group-icon"),
                T.h("span", { class: "sb-group-name", text: folder.name }),
                T.h("span", { class: "sb-group-count", text: String(bots.length) }),
                unread ? T.h("span", { class: "bot-unread", text: C.unreadText(unread), "aria-label": t("unreadCount", { n: unread }) }) : null,
                T.icon("chevron", "sb-group-chev"),
            ],
        );
        T.ctxmenu.attach(row, () => C.tabMenuItems(folder.id));
        row.addEventListener("click", () => toggleFolderCollapsed(folder.id));
        row.addEventListener("keydown", (e) => {
            if ((e.key === "Enter" || e.key === " ") && !e.isComposing) {
                e.preventDefault();
                toggleFolderCollapsed(folder.id);
            }
        });
        return row;
    }

    async function assignChatFolder(chat, folderId) {
        try {
            const folder = folderId || "";
            const r = chat.isGroup ? await T.api.updateGroup(chat.uuid, { folder }) : await T.api.updateAgent(chat.id, { folder });
            state.applyAgents(r);
        } catch (err) {
            T.toast.show("error", T.api.errorText(err, t("errorPrefix")));
        }
    }

    function buildTab(id, name) {
        const tab = T.h("div", { class: "sb-tab", role: "tab", tabindex: "0", title: name, dataset: { folder: id } }, [
            T.h("span", { class: "sb-tab-in" }, [
                T.h("span", { class: "sb-tab-name", text: name }),
                T.h("span", { class: "sb-tab-count", hidden: true }),
            ]),
        ]);
        T.ctxmenu.attach(tab, () => C.tabMenuItems(id));
        tab.addEventListener("click", () => setActiveFolder(id));
        tab.addEventListener("keydown", (e) => {
            if ((e.key === "Enter" || e.key === " ") && !e.isComposing) {
                e.preventDefault();
                setActiveFolder(id);
            }
        });
        return tab;
    }

    const tabInd = T.h("span", { class: "sb-tab-ind", "aria-hidden": "true" });

    function placeTabIndicator(animate) {
        const tab = tabsEl.querySelector(".sb-tab.active");
        const inner = tab?.querySelector(".sb-tab-in");
        if (!inner || !tab.offsetWidth) return;
        tabInd.classList.toggle("no-anim", !animate);
        tabInd.style.width = `${inner.offsetWidth}px`;
        tabInd.style.transform = `translateX(${inner.offsetLeft}px)`;
        if (!animate) {
            void tabInd.offsetWidth;
            tabInd.classList.remove("no-anim");
        }
        const left = tab.offsetLeft - 12;
        const right = tab.offsetLeft + tab.offsetWidth + 12;
        if (left < tabsEl.scrollLeft) tabsEl.scrollTo({ left, behavior: animate ? "smooth" : "auto" });
        else if (right > tabsEl.scrollLeft + tabsEl.clientWidth)
            tabsEl.scrollTo({ left: right - tabsEl.clientWidth, behavior: animate ? "smooth" : "auto" });
    }

    function neighborFolder(dir) {
        const folders = state.state.folders || [];
        if (!folders.length || foldersInList()) return null;
        const order = ["", ...folders.map((f) => f.id)];
        const to = order.indexOf(activeFolderId()) + dir;
        return to >= 0 && to < order.length ? order[to] : null;
    }

    function initFolderSwipe() {
        const SWIPE_LOCK_PX = 10;
        const SWIPE_COMMIT_PX = 64;
        const SWIPE_FLICK_PX_MS = 0.45;
        const SETTLE_MS = 260;
        const SETTLE = `transform ${SETTLE_MS}ms cubic-bezier(0.2, 0.8, 0.2, 1)`;
        let sw = null;
        let ghost = null;
        let settleTimer = 0;
        const dropGhost = () => {
            clearTimeout(settleTimer);
            ghost?.el.remove();
            ghost = null;
            listEl.style.transition = "";
            listEl.style.transform = "";
        };
        const fillGhost = (dir, folderId) => {
            if (ghost?.dir === dir) return;
            ghost?.el.remove();
            const el = T.h("div", { class: "sb-scroll sb-ghost", "aria-hidden": "true" }, C.listRows(folderId));
            el.style.top = `${listEl.offsetTop}px`;
            el.style.height = `${listEl.offsetHeight}px`;
            sidebarEl.append(el);
            ghost = { el, dir };
        };
        listEl.addEventListener(
            "touchstart",
            (e) => {
                dropGhost();
                sw = e.touches.length === 1 ? { x: e.touches[0].clientX, y: e.touches[0].clientY, at: e.timeStamp, lock: null, dx: 0 } : null;
            },
            { passive: true },
        );
        listEl.addEventListener(
            "touchmove",
            (e) => {
                if (!sw || e.touches.length !== 1) return;
                const dx = e.touches[0].clientX - sw.x;
                const dy = e.touches[0].clientY - sw.y;
                if (sw.lock === null) {
                    if (Math.abs(dx) > SWIPE_LOCK_PX && Math.abs(dx) > Math.abs(dy) * 1.5) sw.lock = "x";
                    else if (Math.abs(dy) > SWIPE_LOCK_PX) sw.lock = "y";
                }
                if (sw.lock !== "x") return;
                sw.dx = dx;
                const dir = dx < 0 ? 1 : -1;
                const next = neighborFolder(dir);
                listEl.classList.remove("slide-next", "slide-prev");
                listEl.style.transition = "none";
                if (next === null) {
                    ghost?.el.remove();
                    ghost = null;
                    listEl.style.transform = `translateX(${dx * 0.2}px)`;
                    return;
                }
                fillGhost(dir, next);
                listEl.style.transform = `translateX(${dx}px)`;
                ghost.el.style.transform = `translateX(${dx + dir * listEl.offsetWidth}px)`;
            },
            { passive: true },
        );
        const end = (e) => {
            const cur = sw;
            sw = null;
            if (cur?.lock !== "x") return;
            const dir = cur.dx < 0 ? 1 : -1;
            const w = listEl.offsetWidth;
            const speed = Math.abs(cur.dx) / Math.max(1, e.timeStamp - cur.at);
            const commit = e.type === "touchend" && (Math.abs(cur.dx) > SWIPE_COMMIT_PX || (speed > SWIPE_FLICK_PX_MS && Math.abs(cur.dx) > 24));
            const next = commit && ghost ? neighborFolder(dir) : null;
            if (next === null) {
                listEl.style.transition = SETTLE;
                listEl.style.transform = "";
                if (ghost) {
                    ghost.el.style.transition = SETTLE;
                    ghost.el.style.transform = `translateX(${dir * w}px)`;
                }
                settleTimer = setTimeout(dropGhost, SETTLE_MS);
                return;
            }
            const from = activeFolderId();
            const fromTop = listEl.scrollTop;
            setActiveFolder(next, false);
            listEl.scrollTop = 0;
            ghost.el.replaceChildren(...C.listRows(from));
            ghost.el.scrollTop = fromTop;
            ghost.el.style.transform = `translateX(${cur.dx}px)`;
            listEl.style.transition = "none";
            listEl.style.transform = `translateX(${cur.dx + dir * w}px)`;
            void listEl.offsetWidth;
            listEl.style.transition = SETTLE;
            listEl.style.transform = "translateX(0)";
            ghost.el.style.transition = SETTLE;
            ghost.el.style.transform = `translateX(${-dir * w}px)`;
            settleTimer = setTimeout(dropGhost, SETTLE_MS);
        };
        listEl.addEventListener("touchend", end, { passive: true });
        listEl.addEventListener("touchcancel", end, { passive: true });

        const WHEEL_COMMIT_PX = 50;
        const WHEEL_IDLE_MS = 160;
        let wheelAcc = 0;
        let wheelLocked = false;
        let wheelIdle = 0;
        listEl.addEventListener(
            "wheel",
            (e) => {
                if (Math.abs(e.deltaX) <= Math.abs(e.deltaY)) return;
                if (!(state.state.folders || []).length || foldersInList()) return;
                e.preventDefault();
                clearTimeout(wheelIdle);
                wheelIdle = setTimeout(() => {
                    wheelAcc = 0;
                    wheelLocked = false;
                }, WHEEL_IDLE_MS);
                if (wheelLocked) return;
                wheelAcc += e.deltaX;
                if (Math.abs(wheelAcc) < WHEEL_COMMIT_PX) return;
                const next = neighborFolder(wheelAcc > 0 ? 1 : -1);
                if (next !== null) setActiveFolder(next);
                wheelLocked = true;
                wheelAcc = 0;
            },
            { passive: false },
        );
        listEl.addEventListener("animationend", () => listEl.classList.remove("slide-next", "slide-prev"));
    }

    let tabsSig = null;

    function syncTabs(active, counts) {
        let moved = false;
        for (const tab of tabsEl.querySelectorAll(".sb-tab")) {
            const on = tab.dataset.folder === active;
            if (tab.classList.contains("active") !== on) moved = true;
            tab.classList.toggle("active", on);
            tab.setAttribute("aria-selected", String(on));
            const n = counts.get(tab.dataset.folder) || 0;
            const badge = tab.querySelector(".sb-tab-count");
            const text = C.unreadText(n);
            if (badge.hidden !== !n || (n && badge.textContent !== text)) {
                badge.hidden = !n;
                badge.textContent = n ? text : "";
                moved = true;
            }
        }
        return moved;
    }

    function renderTabs() {
        if (!tabsEl) return;
        const folders = state.state.folders || [];
        tabsEl.hidden = foldersInList();
        if (tabsEl.hidden) {
            tabsEl.replaceChildren();
            tabsSig = null;
            return;
        }

        const counts = new Map();
        for (const b of state.chats()) {
            if (!C.unreadOf(b)) continue;
            const f = folderOf(b);
            if (f) counts.set(f, (counts.get(f) || 0) + 1);
            if (!f || !allExcludesFoldered()) counts.set("", (counts.get("") || 0) + 1);
        }
        const tabs = [{ id: "", name: t("folderAll"), folder: null }];
        for (const f of folders) tabs.push({ id: f.id, name: f.name, folder: f });

        const sig = JSON.stringify(tabs.map((x) => [x.id, x.name]));
        const rebuilt = sig !== tabsSig;
        if (rebuilt) {
            tabsSig = sig;
            tabsEl.replaceChildren(...tabs.map((x) => buildTab(x.id, x.name)), tabInd);
        }
        const active = activeFolderId();
        const moved = syncTabs(active, counts);
        if (rebuilt || moved) placeTabIndicator(!rebuilt);
    }

    C.activeFolderId = activeFolderId;
    C.foldersInList = foldersInList;
    C.isFolderCollapsed = isFolderCollapsed;
    C.buildFolderHeader = buildFolderHeader;
    C.folderOf = folderOf;
    C.allExcludesFoldered = allExcludesFoldered;
    C.assignChatFolder = assignChatFolder;
    C.placeTabIndicator = placeTabIndicator;
    C.initFolderSwipe = initFolderSwipe;
    C.renderTabs = renderTabs;
})(window.Taby);
