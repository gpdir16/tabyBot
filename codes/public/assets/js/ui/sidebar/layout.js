((T) => {
    "use strict";

    T.sidebarCtx ??= {};
    const C = T.sidebarCtx;
    const t = (k, v) => T.i18n.t(k, v);
    const collapseBtn = document.getElementById("btnCollapse");
    const resizeEl = document.getElementById("sbResize");
    const sidebarEl = document.getElementById("sidebar");
    const mainEl = document.getElementById("main");
    const menuBtn = document.getElementById("btnMenu");
    const sbScrim = document.getElementById("sbScrim");
    const mobileMq = window.matchMedia("(max-width: 860px)");

    const W_KEY = "tabybot.sidebar.w";

    const C_KEY = "tabybot.sidebar.collapsed";

    C.collapsedState = false;

    let currentWidth = 300;

    function applyWidth(w) {
        currentWidth = w;
        sidebarEl.style.setProperty("--sb-w", `${w}px`);
        document.documentElement.style.setProperty("--sidebar-w", `${w}px`);
    }

    function applyCollapsed(collapsed) {
        sidebarEl.classList.toggle("collapsed", !!collapsed);
        document.body.classList.toggle("sb-collapsed", !!collapsed && !C.isMobile());
        sidebarEl.setAttribute("aria-hidden", collapsed && !C.isMobile() ? "true" : "false");
        collapseBtn.setAttribute("aria-expanded", String(!collapsed));
        const label = collapsed ? t("expand") : t("collapse");
        collapseBtn.setAttribute("data-tip", label);
        collapseBtn.setAttribute("aria-label", label);
        if (menuBtn && !C.isMobile()) {
            menuBtn.setAttribute("aria-expanded", String(!collapsed));
            const menuLabel = collapsed ? t("expand") : t("menu");
            menuBtn.setAttribute("data-tip", menuLabel);
            menuBtn.setAttribute("aria-label", menuLabel);
        }
    }

    const lsGet = (k) => {
        try {
            return localStorage.getItem(k);
        } catch {
            return null;
        }
    };

    const lsSet = (k, v) => {
        try {
            localStorage.setItem(k, v);
        } catch {
            // 저장소를 쓸 수 없는 환경(사생활 보호 모드 등)에서는 저장하지 않고 넘어간다
        }
    };

    function expandSidebar() {
        if (!C.collapsedState) return;
        C.collapsedState = false;
        lsSet(C_KEY, "0");
        applyCollapsed(false);
    }

    function initResize() {
        const savedW = Number(lsGet(W_KEY));
        if (savedW >= 240 && savedW <= 460) applyWidth(savedW);
        applyCollapsed(lsGet(C_KEY) === "1");
        C.collapsedState = lsGet(C_KEY) === "1";
        let dragging = false;
        resizeEl.addEventListener("pointerdown", (e) => {
            dragging = true;
            resizeEl.setPointerCapture(e.pointerId);
            document.body.classList.add("resizing");
        });
        resizeEl.addEventListener("pointermove", (e) => {
            if (!dragging) return;
            const left = sidebarEl.getBoundingClientRect().left;
            const w = Math.min(460, Math.max(240, e.clientX - left));
            applyWidth(w);
        });
        resizeEl.addEventListener("pointerup", () => {
            if (!dragging) return;
            dragging = false;
            document.body.classList.remove("resizing");
            lsSet(W_KEY, String(currentWidth));
        });
        collapseBtn.addEventListener("click", () => {
            const next = !C.collapsedState;
            lsSet(C_KEY, next ? "1" : "0");
            C.collapsedState = next;
            applyCollapsed(next);
            if (T.tooltip) T.tooltip.hide();
        });
        if (menuBtn) {
            menuBtn.addEventListener("click", () => {
                if (C.isMobile()) {
                    C.showMobileList();
                    return;
                }
                expandSidebar();
                if (T.tooltip) T.tooltip.hide();
            });
        }
        if (sbScrim) {
            sbScrim.addEventListener("click", () => C.setMobileOpen(false));
        }
        const onMq = () => {
            if (!C.isMobile()) {
                document.body.classList.remove("mobile-chat");
                mainEl?.removeAttribute("aria-hidden");
                C.setMobileOpen(false);
                applyCollapsed(C.collapsedState);
            } else {
                applyCollapsed(false);
                C.setMobileChatFromRoute();
            }
            C.syncMobileNavigation();
        };
        if (mobileMq.addEventListener) mobileMq.addEventListener("change", onMq);
        else mobileMq.addListener(onMq);
        window.addEventListener("popstate", C.setMobileChatFromRoute);
        window.addEventListener("pageshow", C.setMobileChatFromRoute);
        onMq();
    }

    C.reloadPrefs = () => {
        const savedW = Number(lsGet(W_KEY));
        if (savedW >= 240 && savedW <= 460) applyWidth(savedW);
        const collapsed = lsGet(C_KEY) === "1";
        C.collapsedState = collapsed;
        applyCollapsed(collapsed);
    };
    C.applyCollapsed = applyCollapsed;
    C.lsGet = lsGet;
    C.lsSet = lsSet;
    C.expandSidebar = expandSidebar;
    C.initResize = initResize;
})(window.Taby);
