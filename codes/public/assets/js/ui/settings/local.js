((T) => {
    "use strict";

    T.settingsCtx ??= {};
    const C = T.settingsCtx;
    const t = (k, v) => T.i18n.t(k, v);

    function buildLocal(body, win) {
        const sec = T.h("div", { class: "set-section" });
        body.append(sec);

        const curTheme = document.documentElement.dataset.theme === "light" ? "light" : "dark";
        sec.append(
            T.h("div", { class: "set-group" }, [
                T.h("div", { class: "set-row" }, [
                    T.h("span", { class: "set-label", text: t("theme") }),
                    C.settingSelect(
                        [
                            { value: "dark", label: t("dark") },
                            { value: "light", label: t("light") },
                        ],
                        curTheme,
                        (v) => {
                            if (T.app) T.app.applyTheme(v);
                        },
                        t("theme"),
                    ),
                ]),
            ]),
        );

        sec.append(
            T.h("div", { class: "set-group" }, [
                C.navRow(t("lockTitle"), T.secureStorage?.isLockEnabled?.() ? t("securityOn") : t("securityOff"), () => win.open("s.lock")),
            ]),
        );

        if (T.notifications?.canInstall() || T.notifications?.canGuideInstall()) {
            sec.append(
                T.h("div", { class: "set-group" }, [
                    C.actionRow(t("installApp"), () => {
                        if (T.notifications.canInstall()) T.notifications.promptInstall().then(() => win.rebuild());
                        else T.notifications.showInstallGuide();
                    }),
                ]),
            );
        }
    }

    C.defineTab("local", { on: ["settings", "pwa"], build: buildLocal });
})(window.Taby);
