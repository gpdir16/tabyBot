((T) => {
    "use strict";

    const TOOLTIP_ID = "globalTooltip";
    let tooltipEl = null;
    let currentTarget = null;

    function ensureTooltip() {
        if (tooltipEl) return tooltipEl;
        tooltipEl = T.h("div", { id: TOOLTIP_ID, role: "tooltip" });
        document.body.append(tooltipEl);
        return tooltipEl;
    }

    function place(target) {
        if (!target?.isConnected) return;
        ensureTooltip();
        const rect = target.getBoundingClientRect();
        const text = target.getAttribute("data-tip") || "";
        tooltipEl.textContent = text;

        const above = rect.top >= 42;
        const half = tooltipEl.offsetWidth / 2;
        const left = Math.min(Math.max(rect.left + rect.width / 2, half + 12), window.innerWidth - half - 12);
        tooltipEl.style.left = `${left}px`;
        tooltipEl.style.top = above ? `${rect.top - 7}px` : `${rect.bottom + 7}px`;
        tooltipEl.style.transform = `translate(-50%, ${above ? "-100%" : "0"}) translateY(${above ? "-2px" : "2px"})`;
        tooltipEl.classList.add("visible");
    }

    function hide() {
        currentTarget = null;
        tooltipEl?.classList.remove("visible");
        if (tooltipEl) tooltipEl.textContent = "";
    }

    function isTipVisible(el) {
        if (!el?.isConnected || el.disabled) return false;
        if (el.classList.contains("hidden")) return false;
        const style = window.getComputedStyle(el);
        if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") return false;
        const rect = el.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
    }

    function handleOver(event) {
        if (event.pointerType === "touch") return;
        const target = event.target.closest("[data-tip]");
        if (!isTipVisible(target)) {
            hide();
            return;
        }
        currentTarget = target;
        place(target);
    }

    function init() {
        document.addEventListener("pointerover", handleOver);
        document.addEventListener("pointerout", (event) => {
            if (!currentTarget) return;
            if (event.target === currentTarget && !event.relatedTarget?.closest?.("[data-tip]")) hide();
        });
        document.addEventListener("pointerdown", hide, true);
        document.addEventListener("keydown", (e) => {
            if (e.key === "Escape") hide();
        });
        document.addEventListener("scroll", hide, { passive: true, capture: true });
        window.addEventListener("resize", hide);
        window.addEventListener("blur", hide);
        if (T.i18n?.onChange) T.i18n.onChange(hide);
    }

    T.tooltip = { init, hide };
})(window.Taby);
