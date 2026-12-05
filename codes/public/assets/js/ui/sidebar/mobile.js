((T) => {
    "use strict";

    T.sidebarCtx ??= {};
    const C = T.sidebarCtx;
    const t = (k, v) => T.i18n.t(k, v);
    const listEl = document.getElementById("botList");
    const collapseBtn = document.getElementById("btnCollapse");
    const sidebarEl = document.getElementById("sidebar");
    const mainEl = document.getElementById("main");
    const menuBtn = document.getElementById("btnMenu");
    const sbScrim = document.getElementById("sbScrim");
    const mobileMq = window.matchMedia("(max-width: 860px)");

    function isMobile() {
        return mobileMq.matches;
    }

    function setIcon(button, name) {
        button?.querySelector("use")?.setAttribute("href", `#i-${name}`);
    }

    function syncMobileNavigation() {
        const chatOpen = isMobile() && document.body.classList.contains("mobile-chat");
        if (!isMobile()) {
            setIcon(collapseBtn, "chevron-left");
            collapseBtn.setAttribute("data-tip", t(C.collapsedState ? "expand" : "collapse"));
            collapseBtn.setAttribute("aria-label", t(C.collapsedState ? "expand" : "collapse"));
        }
        if (!menuBtn) return;
        if (!isMobile()) {
            setIcon(menuBtn, "menu");
            return;
        }
        setIcon(menuBtn, chatOpen ? "chevron-left" : "menu");
        menuBtn.setAttribute("data-tip", t(chatOpen ? "back" : "menu"));
        menuBtn.setAttribute("aria-label", t(chatOpen ? "back" : "menu"));
        menuBtn.setAttribute("aria-expanded", "false");
    }

    function setMobileChat(open, options) {
        if (!isMobile()) return;
        const chatOpen = !!open;
        const instant = options?.animate === false;
        const activeInHiddenPanel = chatOpen ? sidebarEl.contains(document.activeElement) : mainEl?.contains(document.activeElement);
        document.body.classList.toggle("mobile-route-sync", instant);
        document.body.classList.toggle("mobile-chat", chatOpen);
        sidebarEl.setAttribute("aria-hidden", String(chatOpen));
        mainEl?.setAttribute("aria-hidden", String(!chatOpen));
        setMobileOpen(false);
        syncMobileNavigation();
        if (activeInHiddenPanel) {
            requestAnimationFrame(() => (chatOpen ? menuBtn?.focus({ preventScroll: true }) : document.activeElement?.blur?.()));
        }
        if (instant) requestAnimationFrame(() => document.body.classList.remove("mobile-route-sync"));
    }

    let listBusy = false;

    function showMobileList(options) {
        if (!isMobile() || listBusy) return;
        listBusy = true;
        try {
            setMobileChat(false, { animate: options?.animate });
            if (/^(\/a\/|\/c\/|\/t(?:\/|$))/.test(location.pathname)) T.util.replaceUrl(`/${location.search}${location.hash}`);
            T.app?.renderRoute();
        } finally {
            listBusy = false;
        }
    }

    function setMobileChatFromRoute() {
        if (isMobile()) setMobileChat(/^(\/a\/|\/c\/|\/t(?:\/|$))/.test(location.pathname), { animate: false });
    }

    function setMobileOpen(open) {
        if (open) C.applyCollapsed(false);
        sidebarEl.classList.toggle("mobile-open", !!open);
        if (sbScrim) sbScrim.classList.toggle("open", !!open);
        document.body.classList.toggle("sb-open", !!open);
        if (menuBtn) menuBtn.setAttribute("aria-expanded", String(!!open));
        if (T.tooltip) T.tooltip.hide();
    }

    function openBot(bot) {
        T.util.pushUrl(`/a/${encodeURIComponent(bot.uuid)}`);
        if (isMobile()) setMobileChat(true);
        T.app?.renderRoute();
    }

    function initTouchDefer() {
        const release = (e) => {
            if (e.touches.length) return;
            C.listTouching = false;
            if (C.renderPending) C.render();
        };
        listEl.addEventListener("touchstart", () => (C.listTouching = true), { passive: true });
        document.addEventListener("touchend", release, { passive: true, capture: true });
        document.addEventListener("touchcancel", release, { passive: true, capture: true });
    }

    C.isMobile = isMobile;
    C.syncMobileNavigation = syncMobileNavigation;
    C.setMobileChat = setMobileChat;
    C.showMobileList = showMobileList;
    C.setMobileChatFromRoute = setMobileChatFromRoute;
    C.setMobileOpen = setMobileOpen;
    C.openBot = openBot;
    C.initTouchDefer = initTouchDefer;
})(window.Taby);
