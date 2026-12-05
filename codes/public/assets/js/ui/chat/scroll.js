((T) => {
    "use strict";

    T.chatCtx ??= {};
    const C = T.chatCtx;
    const t = (k, v) => T.i18n.t(k, v);
    const scroller = document.getElementById("scroller");
    const thread = document.getElementById("thread");
    const jump = document.getElementById("jumpLatest");

    jump.setAttribute("aria-label", t("newMessages"));

    C.pinnedBottom = true;

    C.rafPending = false;

    C.liveEls = null;

    C.renderedId = null;

    const scrollMem = new Map();

    let memRaf = 0;

    function chatVisible() {
        return (T.spaces?.space?.() || "chat") === "chat";
    }

    scroller.addEventListener("scroll", () => {
        if (!chatVisible()) return;
        C.pinnedBottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 64;
        updateJump();
        if (memRaf || !C.renderedId) return;
        memRaf = requestAnimationFrame(() => {
            memRaf = 0;
            if (chatVisible() && C.renderedId) scrollMem.set(C.renderedId, captureScroll());
        });
    });

    jump.addEventListener("click", () => {
        const c = T.state.currentConv();
        if (c?.windowed !== false && (c.turnsNewer > 0 || c.newerGap) && T.state.loadLatestWindow) {
            T.state
                .loadLatestWindow(c.meta?.id || T.state.state.currentId)
                .then(() => scrollToBottom(true))
                .catch(() => scrollToBottom(true));
            return;
        }
        scrollToBottom(true);
    });

    thread.addEventListener(
        "load",
        (e) => {
            if (e.target instanceof HTMLImageElement && C.pinnedBottom) scrollToBottom(false);
        },
        true,
    );

    function scrollToBottom(smooth) {
        C.pinnedBottom = true;
        if (chatVisible()) {
            scroller.scrollTo({ top: scroller.scrollHeight, behavior: smooth ? "smooth" : "auto" });
        } else if (C.renderedId) {
            scrollMem.set(C.renderedId, { pinned: true });
        }
        updateJump();
    }

    function captureScroll() {
        if (!chatVisible()) return (C.renderedId && scrollMem.get(C.renderedId)) || { pinned: C.pinnedBottom };
        if (C.pinnedBottom) return { pinned: true };
        const mem = { top: scroller.scrollTop, midx: null, dy: 0, pinned: false };
        const rect = scroller.getBoundingClientRect();
        const padTop = parseFloat(getComputedStyle(scroller).paddingTop) || 0;
        const line = rect.top + padTop;
        const cx = rect.left + rect.width / 2;
        for (const probe of [2, 30, 90]) {
            const y = line + probe;
            if (y > rect.bottom - 4) break;
            const hit = document.elementFromPoint(cx, y);
            const row = hit?.closest ? hit.closest(".msg-row[data-midx]") : null;
            if (row) {
                mem.midx = row.dataset.midx;
                mem.dy = row.getBoundingClientRect().top - line;
                break;
            }
        }
        return mem;
    }

    function restoreScroll(mem) {
        if (!chatVisible()) {
            if (C.renderedId) scrollMem.set(C.renderedId, mem && !mem.pinned ? mem : { pinned: true });
            return;
        }
        if (!mem || mem.pinned) {
            scrollToBottom(false);
            return;
        }
        let placed = false;
        if (mem.midx != null) {
            const el = thread.querySelector(`[data-midx="${mem.midx}"]`);
            if (el) {
                const padTop = parseFloat(getComputedStyle(scroller).paddingTop) || 0;
                const want = scroller.getBoundingClientRect().top + padTop + mem.dy;
                scroller.scrollTop += el.getBoundingClientRect().top - want;
                placed = true;
            }
        }
        if (!placed) scroller.scrollTop = mem.top || 0;
        C.pinnedBottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 64;
        updateJump();
    }

    function updateJump() {
        const show = !C.pinnedBottom;
        jump.setAttribute("aria-hidden", String(!show));
        jump.tabIndex = show ? 0 : -1;
        jump.classList.toggle("show", show);
    }

    C.scrollMem = scrollMem;
    C.chatVisible = chatVisible;
    C.scrollToBottom = scrollToBottom;
    C.captureScroll = captureScroll;
    C.restoreScroll = restoreScroll;
    C.updateJump = updateJump;
})(window.Taby);
