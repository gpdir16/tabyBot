((T) => {
    "use strict";

    const root = document.getElementById("toasts");
    const SHOW_MS = 2600;
    const SHOW_ERROR_MS = 4000;
    const OUT_MS = 200;

    let current = null;
    let timer = 0;

    function dismiss(el) {
        if (!el?.isConnected) return;
        if (current === el) current = null;
        el.classList.remove("in");
        el.classList.add("out");
        setTimeout(() => el.remove(), OUT_MS);
    }

    function show(level, text) {
        const message = String(text == null ? "" : text).trim();
        if (!root || !message) return;
        const failed = level === "error" || level === "warn";
        dismiss(current);
        const el = T.h("div", { class: `toast${failed ? " error" : ""}` }, [T.h("span", { text: message })]);
        el.addEventListener("click", () => dismiss(el));
        root.append(el);
        current = el;
        requestAnimationFrame(() => requestAnimationFrame(() => el.classList.add("in")));
        clearTimeout(timer);
        timer = setTimeout(() => dismiss(el), failed ? SHOW_ERROR_MS : SHOW_MS);
    }

    T.toast = { show };
})(window.Taby);
