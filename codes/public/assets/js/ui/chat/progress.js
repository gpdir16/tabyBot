((T) => {
    "use strict";

    const FADE_LAYERS = 8;

    function buildFades() {
        const layer = () => T.h("i");
        const top = T.h("div", { class: "pblur pf-top" }, Array.from({ length: FADE_LAYERS }, layer));
        const bottom = T.h("div", { class: "pblur pf-bottom" }, Array.from({ length: FADE_LAYERS }, layer));
        return [top, bottom];
    }

    function updateFades(card) {
        const list = card.querySelector(".progress-steps");
        const top = card.querySelector(".pf-top");
        const bottom = card.querySelector(".pf-bottom");
        if (!list || !top || !bottom) return;
        const over = list.scrollHeight > list.clientHeight + 1;
        const atTop = list.scrollTop <= 2;
        const atBottom = list.scrollTop + list.clientHeight >= list.scrollHeight - 2;
        list.classList.toggle("overflowing", over);
        list.classList.toggle("at-top", !over || atTop);
        list.classList.toggle("at-bottom", !over || atBottom);
        top.style.display = over && !atTop ? "" : "none";
        bottom.style.display = over && !atBottom ? "" : "none";
    }

    function buildCard() {
        const card = T.h("div", { class: "bubble progress-bubble" });
        card.append(
            T.h("div", { class: "progress-head" }, [
                T.h("div", { class: "nt-bar progress-flow" }, [T.h("i")]),
                T.h("span", { class: "progress-count" }),
            ]),
        );
        const viewport = T.h("div", { class: "progress-viewport" });
        viewport.append(T.h("div", { class: "progress-steps" }));
        viewport.append(...buildFades());
        card.append(viewport);
        card.querySelector(".progress-steps").addEventListener("scroll", () => updateFades(card), { passive: true });
        return card;
    }

    function render(el, live) {
        const steps = Array.isArray(live.progress) ? live.progress : [];
        if (!steps.length) {
            el._pCard = null;
            el.replaceChildren();
            el.classList.add("hidden");
            return;
        }
        const t = (k, p) => T.i18n.t(k, p);

        let card = el._pCard && el.contains(el._pCard) ? el._pCard : null;
        if (!card) {
            el.replaceChildren();
            card = buildCard();
            el.append(card);
            el._pCard = card;
            el.classList.remove("hidden");
        }

        const done = steps.filter((s) => s.done).length;
        const pct = Math.round((done / steps.length) * 100);
        card.querySelector(".nt-bar > i").style.width = `${pct}%`;
        card.querySelector(".progress-count").textContent = t("progressCount", { done, total: steps.length });

        const list = card.querySelector(".progress-steps");
        let currentShown = false;
        list.replaceChildren(
            ...steps.map((s) => {
                let cls = "todo";
                let mark;
                if (s.done) {
                    cls = "done";
                    mark = T.icon("check", "prog-mark");
                } else if (!currentShown) {
                    cls = "current";
                    currentShown = true;
                    mark = T.icon("circle-fill", "prog-mark");
                } else {
                    mark = T.icon("circle", "prog-mark");
                }
                return T.h("div", { class: `progress-row ${cls}` }, [mark, T.h("span", { class: "prog-name", text: s.title || "?" })]);
            }),
        );

        const cur = list.querySelector(".progress-row.current");
        if (cur) {
            const target = cur.offsetTop - list.offsetTop - list.clientHeight / 2 + cur.offsetHeight / 2;
            if (Math.abs(list.scrollTop - target) > 2) list.scrollTo({ top: target, behavior: "smooth" });
        }
        updateFades(card);
    }

    T.progressUI = { render };
})(window.Taby);
