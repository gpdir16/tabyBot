((T) => {
    "use strict";

    T.ctxCtx ??= {};
    const C = T.ctxCtx;

    function cancelPress() {
        clearTimeout(C.lpTimer);
        clearTimeout(C.fbTimer);
        C.lp?.spec?.source?.classList.remove("ctx-pressing");
        C.lp = null;
    }

    function setHighlight(el) {
        if (el === C.hl) return;
        C.hl?.classList.remove("hl");
        C.hl = el;
        if (el) {
            el.classList.add("hl");
            C.haptic();
        }
    }

    function init() {
        document.addEventListener("contextmenu", (e) => {
            if (e.defaultPrevented) return;
            if (C.layer && C.openedByPress && Date.now() - C.openedAt < C.ANDROID_DUP_MS) {
                e.preventDefault();
                return;
            }
            const touch =
                e.pointerType === "touch" || e.sourceCapabilities?.firesTouchEvents === true || (!e.pointerType && C.lastPointerType === "touch");
            const spec = C.resolve(e.target, touch);
            if (!spec) {
                C.close(true);
                if (touch) e.preventDefault();
                return;
            }
            e.preventDefault();
            C.close(true);
            C.open({ ...spec, x: e.clientX, y: e.clientY, touch });
        });

        document.addEventListener(
            "pointerdown",
            (e) => {
                C.lastPointerType = e.pointerType || "mouse";
                C.suppressClick = false;
                if (e.pointerType !== "touch" || !e.isPrimary) return;
                cancelPress();
                if (C.layer || C.selectingRow?.contains(e.target)) return;
                const press = { x: e.clientX, y: e.clientY, target: e.target, spec: null };
                C.lp = press;
                C.fbTimer = setTimeout(() => {
                    if (C.lp !== press) return;
                    press.spec = C.resolve(press.target, true);
                    press.spec?.source?.classList.add("ctx-pressing");
                }, C.PRESS_FEEDBACK_MS);
                C.lpTimer = setTimeout(() => {
                    if (C.lp !== press) return;
                    const spec = press.spec;
                    cancelPress();
                    if (!spec) return;
                    C.haptic();
                    if (!C.open({ ...spec, x: press.x, y: press.y, touch: true })) return;
                    C.openedByPress = true;
                    C.sliding = true;
                    C.slideFrom = "press";
                    C.suppressClick = true;
                }, C.LONG_PRESS_MS);
            },
            { passive: true },
        );
        document.addEventListener(
            "pointermove",
            (e) => {
                if (!C.lp || e.pointerType !== "touch") return;
                if (Math.hypot(e.clientX - C.lp.x, e.clientY - C.lp.y) > C.LONG_PRESS_MOVE_PX) cancelPress();
            },
            { passive: true },
        );
        const onPointerEnd = (e) => {
            if (e?.type === "pointercancel" && C.lp?.target?.closest?.(C.EDITABLE)) return;
            cancelPress();
        };
        document.addEventListener("pointerup", onPointerEnd, { passive: true });
        document.addEventListener("pointercancel", onPointerEnd, { passive: true });
        document.addEventListener("scroll", () => cancelPress(), { passive: true, capture: true });

        const itemAt = (touch) => document.elementFromPoint(touch.clientX, touch.clientY)?.closest?.(".ctx-item") || null;
        document.addEventListener(
            "touchstart",
            (e) => {
                if (!C.layer || !C.cur.sheet || e.touches.length !== 1) return;
                C.sliding = true;
                C.slideFrom = C.menuEl.contains(e.target) ? "menu" : "backdrop";
                setHighlight(itemAt(e.touches[0]));
            },
            { passive: true, capture: true },
        );
        document.addEventListener(
            "touchmove",
            (e) => {
                if (!C.layer || !C.cur.sheet) return;
                e.stopPropagation();
                const touch = e.touches[0];
                if (C.cur.pane.scrollHeight > C.cur.pane.clientHeight + 1 && C.cur.pane.contains(e.target)) {
                    C.sliding = false;
                    setHighlight(null);
                    return;
                }
                if (e.cancelable) e.preventDefault();
                if (C.sliding && touch) setHighlight(itemAt(touch));
            },
            { passive: false, capture: true },
        );
        const onTouchEnd = (e) => {
            if (!C.sliding) return;
            C.sliding = false;
            const el = C.hl;
            const from = C.slideFrom;
            C.slideFrom = "press";
            setHighlight(null);
            if (!C.layer || e.type !== "touchend") return;
            if (el) {
                if (e.cancelable) e.preventDefault();
                C.activate(el);
            } else if (from === "backdrop") {
                if (e.cancelable) e.preventDefault();
                C.close();
            }
        };
        document.addEventListener("touchend", onTouchEnd, { passive: false, capture: true });
        document.addEventListener("touchcancel", onTouchEnd, { passive: true, capture: true });

        document.addEventListener(
            "click",
            (e) => {
                if (C.hapticLabel?.contains(e.target)) {
                    e.stopPropagation();
                    return;
                }
                if (!C.suppressClick) return;
                C.suppressClick = false;
                e.preventDefault();
                e.stopPropagation();
            },
            true,
        );

        document.addEventListener("selectionchange", () => {
            if (!C.selectingRow) return;
            const sel = window.getSelection();
            if (!sel || sel.isCollapsed || !C.selectingRow.contains(sel.anchorNode)) C.endTextSelection();
        });
    }

    T.touchPick = (root, selector, onPick, canStart) => {
        let tracking = false;
        let cur = null;
        const set = (el) => {
            if (el === cur) return;
            cur?.classList.remove("hl");
            cur = el;
            if (el) {
                el.classList.add("hl");
                C.haptic();
            }
        };
        const at = (touch) => {
            const el = document.elementFromPoint(touch.clientX, touch.clientY)?.closest?.(selector);
            return el && root.contains(el) ? el : null;
        };
        root.addEventListener(
            "touchstart",
            (e) => {
                tracking = e.touches.length === 1 && (!canStart || canStart(e));
                set(tracking ? at(e.touches[0]) : null);
            },
            { passive: true },
        );
        root.addEventListener(
            "touchmove",
            (e) => {
                if (!tracking) return;
                if (e.cancelable) e.preventDefault();
                set(e.touches[0] ? at(e.touches[0]) : null);
            },
            { passive: false },
        );
        root.addEventListener(
            "touchend",
            (e) => {
                if (!tracking) return;
                tracking = false;
                const el = cur;
                set(null);
                if (!el) return;
                if (e.cancelable) e.preventDefault();
                onPick(el);
            },
            { passive: false },
        );
        root.addEventListener(
            "touchcancel",
            () => {
                tracking = false;
                set(null);
            },
            { passive: true },
        );
    };

    T.ctxmenu = {
        init,
        open: C.open,
        close: () => C.close(),
        isOpen: () => !!C.layer,
        attach(el, items) {
            C.attached.set(el, items);
            return el;
        },
        register: (fn) => C.providers.push(fn),
    };
})(window.Taby);
