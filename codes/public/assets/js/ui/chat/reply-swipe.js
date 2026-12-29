((T) => {
    "use strict";

    T.chatCtx ??= {};
    const C = T.chatCtx;

    const MAX_SHIFT = 72;
    const FULL_PULL = 56;
    const SETTLE_MS = 180;

    let active = null;

    function applyHint(cur, progress) {
        cur.hint.style.opacity = String(progress);
        cur.hint.style.transform = `translateY(-50%) scale(${0.7 + progress * 0.3})`;
    }

    C.replySwipeStart = (row, target) => {
        if (!row || active) return false;
        const reply = T.ctxCtx?.replyTarget?.(row, target);
        if (!reply) return false;
        const stack = row.querySelector(".msg-stack, .msg-user-stack");
        if (!stack) return false;
        for (const old of row.querySelectorAll(".swipe-reply-hint")) old.remove();
        row.classList.remove("swipe-settling");
        row.classList.add("swipe-replying");
        stack.style.transform = "";
        const hint = T.h("div", { class: "swipe-reply-hint", "aria-hidden": "true" }, [T.icon("reply")]);
        row.append(hint);
        active = { row, stack, hint, reply };
        applyHint(active, 0);
        return true;
    };

    C.replySwipeMove = (row, dx) => {
        if (!active || active.row !== row) return;
        const pull = Math.max(0, -dx);
        active.stack.style.transform = `translateX(${-Math.min(MAX_SHIFT, pull)}px)`;
        applyHint(active, Math.min(1, pull / FULL_PULL));
    };

    C.replySwipeEnd = (row, commit) => {
        if (!active || active.row !== row) return;
        const cur = active;
        active = null;
        cur.row.classList.remove("swipe-replying");
        cur.row.classList.add("swipe-settling");
        cur.stack.style.transform = "";
        cur.hint.classList.add("settle");
        applyHint(cur, 0);
        setTimeout(() => {
            cur.hint.remove();
            if (!active || active.row !== cur.row) {
                cur.row.classList.remove("swipe-settling");
                cur.stack.style.transform = "";
            }
        }, SETTLE_MS);
        if (commit) T.composer?.startReply?.(cur.reply);
    };
})(window.Taby);
