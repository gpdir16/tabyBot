((T) => {
    "use strict";

    const KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "", "0", "delete"];

    function pinPad({ length = 6, onComplete, onChange, label } = {}) {
        let value = "";
        let disabled = false;
        const t = (key) => T.i18n.t(key);
        const dots = [];
        const dotsEl = T.h("div", { class: "pin-dots", role: "status", "aria-label": label || t("lockPassword") });
        for (let i = 0; i < length; i += 1) {
            const dot = T.h("span", { class: "pin-dot" });
            dots.push(dot);
            dotsEl.append(dot);
        }
        const render = () => {
            dots.forEach((dot, index) => {
                dot.classList.toggle("filled", index < value.length);
            });
            dotsEl.setAttribute("aria-label", `${value.length} / ${length}`);
        };
        const press = (key) => {
            if (disabled) return;
            if (key === "delete") {
                if (!value) return;
                value = value.slice(0, -1);
                render();
                onChange?.(value);
                return;
            }
            if (!/^\d$/.test(key) || value.length >= length) return;
            value += key;
            render();
            onChange?.(value);
            if (value.length === length) onComplete?.(value);
        };
        const keypadEl = T.h(
            "div",
            { class: "pin-keypad", role: "group", "aria-label": label || t("lockPassword") },
            KEYS.map((key) => {
                if (!key) return T.h("span", { class: "pin-key empty", "aria-hidden": "true" });
                const isDelete = key === "delete";
                return T.h(
                    "button",
                    {
                        type: "button",
                        class: `pin-key${isDelete ? " delete" : ""}`,
                        "aria-label": isDelete ? t("delete") : key,
                        onclick: () => press(key),
                    },
                    isDelete ? [T.icon("backspace")] : [T.h("span", { text: key })],
                );
            }),
        );
        render();
        return {
            dots: dotsEl,
            keypad: keypadEl,
            get value() {
                return value;
            },
            press,
            clear() {
                value = "";
                render();
            },
            shake() {
                dotsEl.classList.remove("shake");
                void dotsEl.offsetWidth;
                dotsEl.classList.add("shake");
            },
            setDisabled(next) {
                disabled = Boolean(next);
                for (const button of keypadEl.querySelectorAll("button")) button.disabled = disabled;
            },
        };
    }

    T.pinPad = pinPad;
})(window.Taby);
