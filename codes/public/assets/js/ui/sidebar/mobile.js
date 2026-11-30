/* tabyBot 웹 클라이언트: 모바일 사이드바 전환. */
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
        // 접기 버튼은 데스크톱만 쓴다(휴대폰은 목록이 화면 전체라 접을 것이 없고, 설정도 아래 스페이스 막대에 있다).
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
            // 목록으로 돌아올 때는 포커스를 풀기만 한다. 검색란에 포커스를 주면 접혀 있던 검색 바가 열린다.
            requestAnimationFrame(() => (chatOpen ? menuBtn?.focus({ preventScroll: true }) : document.activeElement?.blur?.()));
        }
        if (instant) requestAnimationFrame(() => document.body.classList.remove("mobile-route-sync"));
    }

    let listBusy = false; // 목록 화면을 여는 중. 이 안에서 renderRoute가 다시 목록을 부르는 고리를 끊는다

    function showMobileList(options) {
        if (!isMobile() || listBusy) return;
        // 목록을 여는 일은 renderRoute → enterChat → showList로 되돌아온다. 그때 다시 들어오면
        // 같은 일을 두 번 하는 것이므로 첫 호출만 진행한다(중첩되면 끝없이 반복된다).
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
        // 대화를 고르면 채팅 스페이스로 간다. 주소를 먼저 바꾸고(push) 라우터에 맡기면
        // 뒤로그가기는 방금 보던 화면(목록이나 검색)으로 돌아가고, 스페이스 전환과 대화 열기가 한 번에 끝난다.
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
        // 문서의 캡처 단계에서 받는다: 뒤로/앞으로 제스처(gestures.js)가 전파를 막아도 놓치지 않는다.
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
