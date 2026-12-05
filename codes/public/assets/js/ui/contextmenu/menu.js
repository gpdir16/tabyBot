((T) => {
    "use strict";

    T.ctxCtx ??= {};
    const C = T.ctxCtx;
    const t = (k, v) => T.i18n.t(k, v);

    const LONG_PRESS_MS = 400;

    const PRESS_FEEDBACK_MS = 110;

    const LONG_PRESS_MOVE_PX = 10;

    const CLOSE_MS = 280;

    const PANE_MS = 280;

    const PANE_SHIFT_PCT = 100;

    const SHEET_MARGIN = 12;

    const PRESS_SCALE = 0.96;

    const LIFT_MARGIN = 8;

    const LIFT_GAP = 8;

    const LIFT_RADIUS = 14;

    const LIFT_MIN_H = 72;

    const ANDROID_DUP_MS = 1200;

    const EDITABLE = "input, textarea, [contenteditable]";

    const providers = [];

    const attached = new WeakMap();

    const itemOf = new WeakMap();

    C.layer = null;

    C.menuEl = null;

    C.cur = null;

    C.openedAt = 0;

    C.openedByPress = false;

    C.lp = null;

    C.lpTimer = 0;

    C.fbTimer = 0;

    C.sliding = false;

    C.slideFrom = "press";

    C.hl = null;

    C.suppressClick = false;

    C.hapticLabel = null;

    function haptic() {
        try {
            if (navigator.vibrate) {
                navigator.vibrate(8);
                return;
            }
            if (!C.hapticLabel) {
                C.hapticLabel = T.h("label", { class: "ctx-haptic", "aria-hidden": "true" }, [
                    T.h("input", { type: "checkbox", switch: "", tabindex: "-1" }),
                ]);
                document.body.append(C.hapticLabel);
            }
            C.hapticLabel.click();
        } catch {
            // 햅틱을 지원하지 않는 기기면 무시한다
        }
    }

    function close(instant) {
        if (!C.layer) return;
        const el = C.layer;
        const state = C.cur;
        const spec = C.cur.spec;
        C.layer = null;
        C.menuEl = null;
        C.cur = null;
        C.sliding = false;
        C.hl = null;
        document.removeEventListener("pointerdown", onDocPointer, true);
        document.removeEventListener("keydown", onDocKey, true);
        window.removeEventListener("resize", onResize);
        spec.anchor?.setAttribute("aria-expanded", "false");
        const done = () => {
            el.remove();
            if (state.lift) spec.source.classList.remove("ctx-source-hidden");
        };
        if (instant) done();
        else {
            el.classList.remove("in");
            el.classList.add("closing");
            if (state.lift) {
                const lift = state.lift;
                lift.el.style.transform = "";
                lift.el.style.height = `${lift.rect.height}px`;
                lift.el.style.borderRadius = C.radiusCss(lift.radii, 1);
                lift.inner.style.transform = "";
            }
            setTimeout(done, CLOSE_MS);
        }
        if (T.tooltip) T.tooltip.hide();
        return CLOSE_MS;
    }

    function onDocPointer(e) {
        if (!C.layer || C.cur.sheet) return;
        if (C.menuEl.contains(e.target) || C.cur.spec.anchor?.contains(e.target)) return;
        close();
    }

    function onDocKey(e) {
        if (e.key === "Escape") {
            e.stopPropagation();
            const anchor = C.cur?.spec.anchor;
            close();
            anchor?.focus();
            return;
        }
        if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
        const items = [...C.cur.pane.querySelectorAll(".ctx-item")];
        if (!items.length) return;
        e.preventDefault();
        const i = items.indexOf(document.activeElement);
        const next = e.key === "ArrowDown" ? (i + 1) % items.length : (i <= 0 ? items.length : i) - 1;
        items[next].focus({ preventScroll: true });
    }

    function onResize() {
        close(true);
    }

    function itemEl(it) {
        const right = it.checked ? T.icon("check", "ctx-check") : it.children ? T.icon("chevron", "ctx-more") : it.icon ? T.icon(it.icon) : null;
        const el = T.h(
            "button",
            {
                class: `ctx-item${it.danger ? " danger" : ""}${it.back ? " ctx-back" : ""}`,
                role: it.checked != null ? "menuitemradio" : "menuitem",
                "aria-checked": it.checked != null ? String(!!it.checked) : null,
                "aria-haspopup": it.children ? "menu" : null,
            },
            it.back
                ? [T.icon("chevron", "ctx-back-icon"), T.h("span", { class: "ctx-label", text: it.label })]
                : [T.h("span", { class: "ctx-label", text: it.label }), right],
        );
        itemOf.set(el, it);
        return el;
    }

    function buildPane() {
        const items = C.cur.stack[C.cur.stack.length - 1].filter(Boolean);
        const kids = [];
        if (C.cur.stack.length > 1) kids.push(itemEl({ label: t("back"), back: true }), T.h("div", { class: "ctx-sep", role: "separator" }));
        for (const it of items) kids.push(it.sep ? T.h("div", { class: "ctx-sep", role: "separator" }) : itemEl(it));
        return T.h("div", { class: "ctx-pane" }, kids);
    }

    function showPane(dir) {
        const prev = C.cur.pane;
        const pane = buildPane();
        C.cur.pane = pane;
        C.hl = null;
        if (!dir || !prev) {
            C.menuEl.replaceChildren(pane);
            C.layout(pane.offsetHeight);
            return;
        }
        const fromH = C.menuEl.offsetHeight;
        C.menuEl.style.height = `${fromH}px`;
        prev.classList.add("ctx-pane-out");
        prev.style.setProperty("--ctx-dx", `${-dir * PANE_SHIFT_PCT}%`);
        pane.classList.add("ctx-pane-in");
        pane.style.setProperty("--ctx-dx", `${dir * PANE_SHIFT_PCT}%`);
        C.menuEl.append(pane);
        const toH = Math.min(pane.offsetHeight, C.maxMenuHeight()) + (C.menuEl.offsetHeight - C.menuEl.clientHeight);
        C.layout(toH);
        void C.menuEl.offsetWidth;
        C.menuEl.style.height = `${toH}px`;
        pane.style.removeProperty("--ctx-dx");
        setTimeout(() => {
            prev.remove();
            if (C.cur?.pane !== pane) return;
            pane.classList.remove("ctx-pane-in");
            C.menuEl.style.height = "";
        }, PANE_MS);
    }

    function activate(el) {
        const it = itemOf.get(el);
        if (!it || !C.cur) return;
        if (it.back) {
            C.cur.stack.pop();
            showPane(-1);
        } else if (it.children) {
            C.cur.stack.push((typeof it.children === "function" ? it.children() : it.children) || []);
            showPane(1);
        } else {
            const sheet = C.cur.sheet;
            const wait = close();
            if (it.defer && sheet) setTimeout(() => it.onSelect?.(), wait);
            else it.onSelect?.();
            return;
        }
        if (!C.cur.sheet) C.cur.pane.querySelector(".ctx-item")?.focus({ preventScroll: true });
    }

    T.haptic = haptic;

    C.LONG_PRESS_MS = LONG_PRESS_MS;
    C.PRESS_FEEDBACK_MS = PRESS_FEEDBACK_MS;
    C.LONG_PRESS_MOVE_PX = LONG_PRESS_MOVE_PX;
    C.SHEET_MARGIN = SHEET_MARGIN;
    C.PRESS_SCALE = PRESS_SCALE;
    C.LIFT_MARGIN = LIFT_MARGIN;
    C.LIFT_GAP = LIFT_GAP;
    C.LIFT_RADIUS = LIFT_RADIUS;
    C.LIFT_MIN_H = LIFT_MIN_H;
    C.ANDROID_DUP_MS = ANDROID_DUP_MS;
    C.EDITABLE = EDITABLE;
    C.providers = providers;
    C.attached = attached;
    C.haptic = haptic;
    C.close = close;
    C.onDocPointer = onDocPointer;
    C.onDocKey = onDocKey;
    C.onResize = onResize;
    C.showPane = showPane;
    C.activate = activate;
})(window.Taby);
