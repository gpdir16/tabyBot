((T) => {
    "use strict";

    T.ctxCtx ??= {};
    const C = T.ctxCtx;

    function restRect(el) {
        const r = el.getBoundingClientRect();
        const cs = getComputedStyle(el);
        const w = parseFloat(cs.width) || el.offsetWidth || r.width;
        const h = parseFloat(cs.height) || el.offsetHeight || r.height;
        const cx = r.left + r.width / 2;
        const cy = r.top + r.height / 2;
        return { left: cx - w / 2, top: cy - h / 2, width: w + 0.5, height: h };
    }

    function visibleTop(source, rect) {
        for (let box = source.parentElement; box && box !== document.body; box = box.parentElement) {
            const s = getComputedStyle(box);
            if (s.overflowY !== "auto" && s.overflowY !== "scroll") continue;
            return Math.max(rect.top, box.getBoundingClientRect().top + (parseFloat(s.paddingTop) || 0));
        }
        return Math.max(rect.top, 0);
    }

    function radiusCss(radii, k) {
        return radii.map((r) => `${r / k}px`).join(" ");
    }

    function buildLift(source) {
        const rect = restRect(source);
        if (rect.width < 8 || rect.height < 8) return null;
        const clone = source.cloneNode(true);
        clone.classList.remove("ctx-pressing");
        clone.classList.add("ctx-clone");
        clone.removeAttribute("id");
        for (const n of clone.querySelectorAll("[id]")) n.removeAttribute("id");
        let root = clone;
        for (let a = source.parentElement; a && a !== document.body; a = a.parentElement) {
            const shell = document.createElement("div");
            shell.className = a.className;
            shell.style.display = "contents";
            shell.style.visibility = "visible";
            shell.append(root);
            root = shell;
        }
        const cs = getComputedStyle(source);
        const radii = [cs.borderTopLeftRadius, cs.borderTopRightRadius, cs.borderBottomRightRadius, cs.borderBottomLeftRadius].map(
            (v) => parseFloat(v) || 0,
        );
        const scale = Math.min(1, (window.innerWidth - 2 * C.LIFT_MARGIN) / rect.width);
        const inner = T.h("div", { class: "ctx-lift-in" }, [root]);
        const el = T.h("div", { class: "ctx-lift", "aria-hidden": "true" }, [inner]);
        clone.style.width = `${rect.width}px`;
        el.style.left = `${rect.left}px`;
        el.style.top = `${rect.top}px`;
        el.style.width = `${rect.width}px`;
        el.style.height = `${rect.height}px`;
        el.style.borderRadius = radiusCss(radii, 1);
        el.style.transform = `scale(${C.PRESS_SCALE})`;
        return { el, inner, clone, rect, radii, scale, seenTop: visibleTop(source, rect) };
    }

    function applyLift() {
        const { el, inner, shown } = C.cur.lift;
        el.style.height = shown.height;
        el.style.transform = shown.transform;
        el.style.borderRadius = shown.radius;
        inner.style.transform = shown.inner;
    }

    function maxMenuHeight() {
        return T.visibleHeight() - 2 * (C.cur.sheet ? C.SHEET_MARGIN : 8);
    }

    function layout(menuH) {
        const vw = window.innerWidth;
        const vh = T.visibleHeight();
        const w = C.menuEl.offsetWidth;
        let left;
        let top;
        let originY = "top";
        let originX = "left";
        if (C.cur.lift) {
            const m = C.SHEET_MARGIN;
            const lift = C.cur.lift;
            const r = lift.rect;
            const k = lift.scale;
            const safeTop = m + (parseFloat(getComputedStyle(C.layer).paddingTop) || 0);
            const room = vh - m - safeTop - C.LIFT_GAP - menuH;
            const fullH = r.height * k;
            const seenH = Math.max(Math.min(fullH, room), Math.min(fullH, C.LIFT_MIN_H));
            const restTop = r.top + (r.height - fullH) / 2;
            let seenTop = Math.max(restTop, safeTop);
            if (seenTop + seenH + C.LIFT_GAP + menuH > vh - m) seenTop = Math.max(safeTop, vh - m - menuH - C.LIFT_GAP - seenH);
            const h = seenH / k;
            const skip = Math.max(0, Math.min(lift.seenTop - r.top, r.height - h));
            lift.shown = {
                height: `${h}px`,
                inner: skip ? `translateY(${-skip}px)` : "",
                transform: `translateY(${seenTop - (r.top + (h - seenH) / 2)}px) scale(${k})`,
                radius: lift.radii.some(Boolean) ? radiusCss(lift.radii, k) : `${C.LIFT_RADIUS / k}px`,
            };
            if (C.layer.classList.contains("in")) applyLift();
            top = seenTop + seenH + C.LIFT_GAP;
            const seenLeft = r.left + (r.width * (1 - k)) / 2;
            const seenRight = seenLeft + r.width * k;
            const rightSide = vw - seenRight < seenLeft;
            left = rightSide ? seenRight - w : seenLeft;
            if (rightSide) originX = "right";
            left = Math.min(Math.max(C.LIFT_MARGIN, left), vw - w - C.LIFT_MARGIN);
        } else {
            const m = 8;
            const anchor = C.cur.spec.anchor;
            if (anchor) {
                const a = anchor.getBoundingClientRect();
                left = a.right - w;
                top = a.bottom + 4;
                originX = "right";
                if (top + menuH > vh - m && a.top - 4 - menuH >= m) {
                    top = a.top - 4 - menuH;
                    originY = "bottom";
                }
            } else if (C.cur.at) {
                left = C.cur.at.left;
                top = C.cur.at.top;
            } else {
                left = C.cur.spec.x || 0;
                top = C.cur.spec.y || 0;
            }
            left = Math.min(Math.max(m, left), vw - w - m);
            top = Math.min(Math.max(m, top), vh - menuH - m);
            if (!anchor) C.cur.at = { left, top };
        }
        C.menuEl.style.left = `${left}px`;
        C.menuEl.style.top = `${top}px`;
        C.menuEl.style.transformOrigin = `${originY} ${originX}`;
    }

    function open(spec) {
        if (C.layer && spec.anchor && C.cur.spec.anchor === spec.anchor) {
            C.close();
            return false;
        }
        C.close(true);
        const items = (spec.items || []).filter(Boolean);
        if (!items.length) return false;
        const lift = spec.touch && spec.source ? buildLift(spec.source) : null;
        const sheet = !!lift;
        C.cur = { spec, sheet, stack: [items], lift, pane: null, at: null };
        C.menuEl = T.h("div", { class: "ctx-menu", role: "menu" });
        C.layer = T.h("div", { class: `ctx-layer${sheet ? " sheet" : ""}` }, [
            sheet ? T.h("div", { class: "ctx-backdrop" }) : null,
            lift?.el,
            C.menuEl,
        ]);
        C.menuEl.addEventListener("click", (e) => {
            const el = e.target.closest?.(".ctx-item");
            if (el) {
                e.stopPropagation();
                C.activate(el);
            }
        });
        if (sheet) {
            C.layer.addEventListener("click", (e) => {
                if (!C.menuEl?.contains(e.target)) C.close();
            });
        }
        document.body.append(C.layer);
        C.showPane(0);
        if (lift) {
            const bg = getComputedStyle(lift.clone).backgroundColor;
            lift.el.classList.toggle("card", bg === "rgba(0, 0, 0, 0)" || bg === "transparent");
            spec.source.classList.add("ctx-source-hidden");
        }
        void C.layer.offsetWidth;
        C.layer.classList.add("in");
        if (lift) applyLift();
        spec.anchor?.setAttribute("aria-expanded", "true");
        document.addEventListener("pointerdown", C.onDocPointer, true);
        document.addEventListener("keydown", C.onDocKey, true);
        window.addEventListener("resize", C.onResize);
        if (!sheet) C.cur.pane.querySelector(".ctx-item")?.focus({ preventScroll: true });
        C.openedAt = Date.now();
        C.openedByPress = false;
        if (T.tooltip) T.tooltip.hide();
        return true;
    }

    C.radiusCss = radiusCss;
    C.maxMenuHeight = maxMenuHeight;
    C.layout = layout;
    C.open = open;
})(window.Taby);
