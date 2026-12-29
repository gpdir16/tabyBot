((T) => {
    "use strict";

    const mainEl = document.getElementById("main");
    const sidebarEl = document.getElementById("sidebar");
    const mobileMq = window.matchMedia("(max-width: 860px)");

    const EDGE_PX = 20;
    const LOCK_PX = 10;
    const COMMIT_RATIO = 0.33;
    const FLICK_PX_MS = 0.5;
    const FLICK_MIN_PX = 30;
    const MESSAGE_COMMIT_PX = 48;
    const MESSAGE_FLICK_MIN_PX = 24;
    const PARALLAX_PCT = 30;
    const SETTLE_MS = 420;
    const SETTLE_EASE = "cubic-bezier(0.32, 0.72, 0, 1)";
    const TAP_MAX_MS = 500;
    const BLOCKERS = ".ctx-layer, .nt-modal, .onb-page:not([hidden]), .onb-modal";
    const OWN_DRAG = "input, textarea, select, [contenteditable], .computer-page, .xterm, .drag-handle";

    function isMobile() {
        return mobileMq.matches;
    }
    function chatOpen() {
        return document.body.classList.contains("mobile-chat");
    }
    function blocked() {
        return T.viewer?.isOpen() || Boolean(document.querySelector(BLOCKERS));
    }

    function scrollsX(el, stopAt) {
        for (let n = el; n && n !== stopAt && n !== document.body; n = n.parentElement) {
            if (!(n instanceof Element) || n.scrollWidth <= n.clientWidth + 1) continue;
            const ox = getComputedStyle(n).overflowX;
            if (ox === "auto" || ox === "scroll") return n;
        }
        return null;
    }

    let g = null;
    let forwardPath = "";
    let settleTimer = 0;
    let settleDone = null;

    function setPanels(mainX, listPct) {
        mainEl.style.transform = `translateX(${mainX}px)`;
        sidebarEl.style.transform = `translateX(${listPct}%)`;
    }

    function clearPanels() {
        document.body.classList.add("mobile-route-sync");
        document.body.classList.remove("gest-drag", "gest-settle");
        mainEl.style.transform = "";
        sidebarEl.style.transform = "";
        requestAnimationFrame(() => document.body.classList.remove("mobile-route-sync"));
    }

    function inMainDragArea(target) {
        return mainEl.contains(target) && !target.closest?.(OWN_DRAG) && !scrollsX(target, mainEl);
    }

    function swipeReplyAt(cur, dx) {
        if (dx >= 0 || !inMainDragArea(cur.target)) return false;
        const row = cur.target.closest?.(".msg-row");
        if (!row || !T.chatCtx?.replySwipeStart?.(row, cur.target)) return false;
        cur.row = row;
        return true;
    }

    function chatOpenMode(cur, dx) {
        if (dx < 0) return swipeReplyAt(cur, dx) ? "message" : null;
        if (dx <= 0) return null;
        if (cur.edge === "left") return "back";
        return inMainDragArea(cur.target) ? "back" : null;
    }

    function pickMode(cur, dx) {
        if (blocked()) return null;
        if (!isMobile()) return swipeReplyAt(cur, dx) ? "message" : null;
        const layer = T.windows?.gesture;
        if (layer?.canPop() && layer.host()?.contains(cur.target)) {
            if (dx <= 0) return null;
            if (cur.edge !== "left" && (cur.target.closest?.(OWN_DRAG) || scrollsX(cur.target, layer.host()))) return null;
            cur.api = layer;
            return "panel";
        }
        if (chatOpen()) return chatOpenMode(cur, dx);
        if (dx < 0 && cur.edge === "right" && forwardPath) return "forward";
        return null;
    }

    function begin(cur) {
        clearTimeout(settleTimer);
        document.body.classList.remove("gest-settle");
        if (cur.mode === "message") {
            T.tooltip?.hide?.();
            return;
        }
        document.body.classList.add("gest-drag");
        if (cur.mode === "panel") cur.views = cur.api.begin();
        if (cur.mode === "forward") {
            setPanels(cur.w, 0);
            T.util.pushUrl(forwardPath);
            T.sidebar?.showChat?.();
            T.app?.renderRoute?.();
        }
        T.tooltip?.hide?.();
    }

    function update(cur, dx) {
        cur.dx = dx;
        if (cur.mode === "message") {
            T.chatCtx?.replySwipeMove?.(cur.row, dx);
            return;
        }
        if (cur.mode === "panel") {
            const x = Math.max(0, dx);
            setViews(cur.views, x, -PARALLAX_PCT * (1 - x / cur.w), false);
        } else if (cur.mode === "back") {
            const x = Math.max(0, dx);
            setPanels(x, -PARALLAX_PCT * (1 - x / cur.w));
        } else {
            const x = Math.min(0, dx);
            setPanels(cur.w + x, -PARALLAX_PCT * (-x / cur.w));
        }
    }

    function finish(cur, e) {
        const dist = Math.abs(cur.dx);
        const speed = dist / Math.max(1, e.timeStamp - cur.at);
        if (cur.mode === "message") {
            const pull = -cur.dx;
            const commit = e.type === "touchend" && pull > 0 && (pull > MESSAGE_COMMIT_PX || (speed > FLICK_PX_MS && pull > MESSAGE_FLICK_MIN_PX));
            T.chatCtx?.replySwipeEnd?.(cur.row, commit);
            return;
        }
        const moved = cur.mode === "forward" ? cur.dx < 0 : cur.dx > 0;
        const commit = e.type === "touchend" && moved && (dist > cur.w * COMMIT_RATIO || (speed > FLICK_PX_MS && dist > FLICK_MIN_PX));
        if (cur.mode === "panel") {
            finishPanel(cur, commit);
            return;
        }
        const mainShown = cur.mode === "back" ? !commit : commit;
        document.body.classList.remove("gest-drag");
        document.body.classList.add("gest-settle");
        setPanels(mainShown ? 0 : cur.w, mainShown ? -PARALLAX_PCT : 0);
        settleTimer = setTimeout(() => {
            if (!mainShown) T.sidebar?.showList?.();
            clearPanels();
        }, SETTLE_MS);
    }

    function setViews({ top, under }, topX, underPct, settle) {
        const transition = settle ? `transform ${SETTLE_MS}ms ${SETTLE_EASE}` : "none";
        top.style.transition = transition;
        under.style.transition = transition;
        top.style.transform = `translateX(${topX}px)`;
        under.style.transform = `translateX(${underPct}%)`;
        top.classList.add("sp-lifted");
    }

    function finishPanel(cur, commit) {
        document.body.classList.remove("gest-drag");
        setViews(cur.views, commit ? cur.w : 0, commit ? 0 : -PARALLAX_PCT, true);
        settleDone = () => {
            settleDone = null;
            for (const el of [cur.views.top, cur.views.under]) {
                el.style.transition = "";
                el.style.transform = "";
                el.classList.remove("sp-lifted");
            }
            cur.api.end(commit, cur.views);
        };
        settleTimer = setTimeout(() => settleDone?.(), SETTLE_MS);
    }

    function tapThrough(cur) {
        const el = document.elementFromPoint(cur.x, cur.y);
        if (!el) return;
        if (el.matches?.("input, textarea, select")) el.focus();
        el.click();
    }

    function initTouch() {
        document.addEventListener(
            "touchstart",
            (e) => {
                if (settleDone) {
                    clearTimeout(settleTimer);
                    settleDone();
                }
                if (e.touches.length !== 1) {
                    if (g?.mode === "message") T.chatCtx?.replySwipeEnd?.(g.row, false);
                    g = null;
                    return;
                }
                if (g?.mode === "message") T.chatCtx?.replySwipeEnd?.(g.row, false);
                const t = e.touches[0];
                const w = window.innerWidth;
                const edge = t.clientX < EDGE_PX ? "left" : t.clientX > w - EDGE_PX ? "right" : null;
                g = { x: t.clientX, y: t.clientY, at: e.timeStamp, edge, lock: null, mode: null, dx: 0, w, guarded: false, target: e.target };
                if (edge && e.cancelable) {
                    e.preventDefault();
                    g.guarded = true;
                }
                if (isMobile() && chatOpen()) forwardPath = location.pathname + location.search;
            },
            { passive: false, capture: true },
        );
        document.addEventListener(
            "touchmove",
            (e) => {
                if (!g || e.touches.length !== 1) return;
                const dx = e.touches[0].clientX - g.x;
                const dy = e.touches[0].clientY - g.y;
                if (g.lock === null) {
                    if (Math.abs(dx) > LOCK_PX && Math.abs(dx) > Math.abs(dy) * 1.5) g.lock = "x";
                    else if (Math.abs(dy) > LOCK_PX) g.lock = "y";
                    if (g.lock === "x") {
                        g.mode = pickMode(g, dx);
                        if (g.mode) begin(g);
                    }
                }
                if (!g.mode) return;
                if (e.cancelable) e.preventDefault();
                e.stopPropagation();
                update(g, dx);
            },
            { passive: false, capture: true },
        );
        let pendingTap = null;
        const end = (e) => {
            const cur = g;
            g = null;
            pendingTap = null;
            if (!cur) return;
            if (cur.mode) {
                if (e.cancelable) e.preventDefault();
                e.stopPropagation();
                finish(cur, e);
                return;
            }
            if (cur.guarded && e.type === "touchend" && cur.lock === null && e.timeStamp - cur.at < TAP_MAX_MS) pendingTap = cur;
        };
        document.addEventListener("touchend", end, { passive: false, capture: true });
        document.addEventListener("touchcancel", end, { passive: true, capture: true });
        document.addEventListener("touchend", (e) => {
            const cur = pendingTap;
            pendingTap = null;
            if (cur && !e.defaultPrevented) tapThrough(cur);
        });
    }

    function cancel() {
        clearTimeout(settleTimer);
        settleDone = null;
        if (g?.mode === "message") T.chatCtx?.replySwipeEnd?.(g.row, false);
        const views = g?.views;
        g = null;
        for (const el of [views?.top, views?.under, ...document.querySelectorAll(".sp-lifted")]) {
            if (!el) continue;
            el.style.transition = "";
            el.style.transform = "";
            el.classList.remove("sp-lifted");
        }
        clearPanels();
    }

    function init() {
        initTouch();
        mobileMq.addEventListener("change", cancel);
    }

    T.gestures = { init };
})(window.Taby);
