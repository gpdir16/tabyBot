((T) => {
    "use strict";

    const t = (k, v) => T.i18n.t(k, v);
    const OUT_MS = 180;

    function confirm(opt) {
        return new Promise((resolve) => {
            const opener = document.activeElement;
            let done = false;

            const finish = (result) => {
                if (done) return;
                done = true;
                el.classList.add("out");
                setTimeout(() => el.remove(), OUT_MS);
                if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
                resolve(result);
            };

            const buttons = [
                T.h("button", { class: "nt-btn", type: "button", text: t("cancel"), onclick: () => finish(false) }),
                T.h("button", {
                    class: `nt-btn strong${opt.danger ? " danger" : ""}`,
                    type: "button",
                    text: opt.confirmLabel || t("noticeOk"),
                    onclick: () => finish(true),
                }),
            ];
            const el = T.h(
                "div",
                {
                    class: "nt-modal",
                    role: "alertdialog",
                    "aria-modal": "true",
                    "aria-labelledby": "cfTitle",
                    "aria-describedby": "cfText",
                    onclick(e) {
                        if (e.target === el) finish(false);
                    },
                },
                [
                    T.h("div", { class: "nt-alert" }, [
                        T.h("div", { class: "nt-alert-body" }, [
                            T.h("h2", { id: "cfTitle", class: "nt-alert-title", text: opt.title }),
                            T.h("p", { id: "cfText", class: "nt-alert-text", text: opt.text || "" }),
                        ]),
                        T.h("div", { class: "nt-alert-btns" }, buttons),
                    ]),
                ],
            );
            el.addEventListener("keydown", (e) => {
                e.stopPropagation();
                if (e.key === "Escape") finish(false);
            });
            T.touchPick(
                el,
                ".nt-btn",
                (btn) => btn.click(),
                (e) => !e.target.closest(".nt-alert-body"),
            );
            document.getElementById("overlayRoot").append(el);
            el.tabIndex = -1;
            el.focus({ preventScroll: true });
        });
    }

    T.confirm = confirm;
})(window.Taby);
