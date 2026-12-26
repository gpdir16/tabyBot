((T) => {
    "use strict";

    T.settingsCtx ??= {};
    const C = T.settingsCtx;
    const { state } = T;
    const t = (k, v) => T.i18n.t(k, v);

    function buildGeneral(body, win) {
        const s = state.state.settings || {};
        const sec = T.h("div", { class: "set-section" });

        const langSel = T.h("select", { "aria-label": t("language") });
        [
            ["en", "English"],
            ["ko", "한국어"],
            ["ja", "日本語"],
        ].forEach(([v, label]) => {
            const o = T.h("option", { value: v, text: label });
            if (T.i18n.getLang() === v) o.selected = true;
            langSel.append(o);
        });
        langSel.addEventListener("change", () => {
            T.i18n.setLang(langSel.value);
            C.put({ language: langSel.value });
        });
        if (state.state.settings?.language && T.i18n.getLang() !== state.state.settings.language) {
            T.i18n.setLang(state.state.settings.language, { persist: false });
            langSel.value = state.state.settings.language;
        } else {
            langSel.value = T.i18n.getLang();
        }
        sec.append(
            T.h("div", { class: "set-row" }, [
                T.h("div", {}, [T.h("div", { class: "set-label", text: t("language") })]),
                T.h("div", { class: "select-wrap" }, [langSel, T.icon("chevron")]),
            ]),
        );

        const tzs =
            typeof Intl.supportedValuesOf === "function"
                ? Intl.supportedValuesOf("timeZone")
                : ["Asia/Seoul", "Asia/Tokyo", "UTC", "America/New_York", "America/Los_Angeles", "Europe/London", "Europe/Berlin"];
        sec.append(
            T.h("div", { class: "set-row" }, [
                T.h("div", { class: "set-label", text: t("timezone") }),
                C.settingSelect(
                    C.presetOptions(
                        [{ value: "", label: t("tzServerDefault") }, ...tzs.map((z) => ({ value: z, label: z }))],
                        s.timezone || "",
                        s.timezone || "",
                    ),
                    s.timezone || "",
                    (v) => C.put({ timezone: v }),
                    t("timezone"),
                ),
            ]),
        );

        const curTheme = document.documentElement.dataset.theme === "light" ? "light" : "dark";
        sec.append(
            T.h("div", { class: "set-row" }, [
                T.h("div", { class: "set-label", text: t("theme") }),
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
        );

        sec.append(T.h("hr", { class: "divider" }));

        sec.append(
            T.h("div", { class: "set-row" }, [
                T.h("div", { class: "set-label", text: t("updateCheck") }),
                C.switchEl(s.updateCheckEnabled, (v) => C.put({ updateCheckEnabled: v }), t("updateCheck")),
            ]),
        );
        sec.append(
            T.h("div", { class: "set-row" }, [
                T.h("div", { class: "set-label", text: t("transportEncryption") }),
                C.switchEl(
                    s.transportEncryption === true,
                    async (v) => {
                        await C.put({ transportEncryption: v });
                        win?.rebuild();
                    },
                    t("transportEncryption"),
                ),
            ]),
        );
        sec.append(T.h("div", { class: "set-desc", text: t("transportEncryptionDesc") }));

        sec.append(T.h("hr", { class: "divider" }));

        sec.append(
            T.h("div", { class: "set-row" }, [
                T.h("div", { class: "set-label", text: t("userTodosEnabled") }),
                C.switchEl(s.userTodosEnabled !== false, (v) => C.put({ userTodosEnabled: v }), t("userTodosEnabled")),
            ]),
        );
        sec.append(T.h("div", { class: "set-desc", text: t("userTodosEnabledDesc") }));

        if (T.notifications?.canInstall() || T.notifications?.canGuideInstall()) {
            sec.append(
                C.actionRow(t("installApp"), () => {
                    if (T.notifications.canInstall()) T.notifications.promptInstall().then(() => win.rebuild());
                    else T.notifications.showInstallGuide();
                }),
            );
        }

        body.append(sec);
    }

    function appendNotifyToggle(sec, win) {
        const support = T.notifications.support();
        const usable = support === "ok" || support === "denied";
        const toggle = C.switchEl(
            usable && T.notifications.enabled(),
            (v) => {
                T.notifications.setOn(v).then((ok) => {
                    if (v && !ok) T.toast.show("error", t("notificationsDenied"));
                    win.rebuild();
                });
            },
            t("notifications"),
        );
        if (!usable) toggle.querySelector("input").disabled = true;
        sec.append(T.h("div", { class: "set-row" }, [T.h("div", { class: "set-label", text: t("notifications") }), toggle]));
        const reason = {
            ok: "notificationsDesc",
            denied: "notificationsBlocked",
            "ios-install": "notificationsIosInstall",
            insecure: "notificationsInsecure",
            unsupported: "notificationsUnsupported",
        }[support];
        sec.append(T.h("div", { class: "set-desc", text: t(reason) }));
        if (usable && T.notifications.enabled()) {
            sec.append(
                C.actionRow(t("notificationsTest"), async () => {
                    T.toast.show("info", t("notificationsTestSending"));
                    const r = await T.notifications.testPush();
                    if (r.delivered) T.toast.show("success", t("notificationsTestSent"));
                    else if (r.ok) T.toast.show("warn", `${t("notificationsTestMissed")}${r.status ? ` (${r.status})` : ""}`);
                    else T.toast.show("error", `${t("notificationsTestFailed")}${r.status ? ` (${r.status})` : ""}`);
                }),
            );
        }
    }

    function buildNotices(body, win) {
        const sec = T.h("div", { class: "set-section" });
        appendNotifyToggle(sec, win);
        sec.append(T.h("hr", { class: "divider" }));

        const tasks = T.notices.tasks();
        if (tasks.length) {
            sec.append(
                T.h("div", { class: "field-label", text: t("tasksRunning") }),
                T.h("div", { class: "nt-list nt-history" }, tasks.map(T.notices.buildTask)),
                T.h("hr", { class: "divider" }),
            );
        }

        sec.append(T.h("div", { class: "set-desc", text: t("noticesDesc") }));
        const list = T.notices.items();
        if (!T.notices.loaded()) {
            T.notices.refresh();
            sec.append(T.h("div", { class: "set-desc", text: t("loading") }));
        } else if (!list.length) {
            sec.append(T.h("div", { class: "set-desc", text: t("noticesEmpty") }));
        } else {
            sec.append(T.h("div", { class: "nt-list nt-history" }, list.map(T.notices.buildRow)));
            const clear = C.actionRow(
                t("noticesClear"),
                async () => {
                    const ok = await T.confirm({
                        title: t("noticesClearConfirmTitle"),
                        text: t("confirmDeleteText"),
                        confirmLabel: t("noticesClear"),
                        danger: true,
                    });
                    if (!ok) return;
                    clear.row.disabled = true;
                    T.notices.clearAll().catch((err) => {
                        clear.row.disabled = false;
                        T.toast.show("error", T.api.errorText(err, t("saveFailed")));
                    });
                },
                { danger: true, own: true },
            );
            sec.append(clear);
        }
        body.append(sec);
    }

    C.defineTab("general", { on: ["settings", "pwa"], build: buildGeneral });
    C.defineTab("notices", { on: ["notices"], build: buildNotices });
})(window.Taby);
