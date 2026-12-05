((T) => {
    "use strict";

    T.settingsCtx ??= {};
    const C = T.settingsCtx;
    const t = (k, v) => T.i18n.t(k, v);

    C.cliLoginPending = null;
    C.oauthPending = null;

    const refreshProfiles = () => T.windows.refresh((w) => w.kind === "s.profile", { force: true });

    let oauthPollTimer = 0;

    let oauthPollTries = 0;

    function stopOauthPoll() {
        clearTimeout(oauthPollTimer);
        oauthPollTimer = 0;
    }

    function startOauthPoll(kind, refresh) {
        stopOauthPoll();
        oauthPollTries = 0;
        const tick = () => {
            if (!C.oauthPending || C.oauthPending.kind !== kind) return;
            oauthPollTries++;
            if (oauthPollTries > 100) return;
            T.api
                .authStatus()
                .then((st) => {
                    if (!C.oauthPending || C.oauthPending.kind !== kind) return;
                    if (st?.[kind]) {
                        C.oauthPending = null;
                        stopOauthPoll();
                        refresh();
                    } else {
                        oauthPollTimer = setTimeout(tick, 3000);
                    }
                })
                .catch(() => {
                    if (C.oauthPending && C.oauthPending.kind === kind) oauthPollTimer = setTimeout(tick, 3000);
                });
        };
        oauthPollTimer = setTimeout(tick, 3000);
    }

    function oauthSection(kind, rerender) {
        const refresh = rerender || refreshProfiles;
        const inSettings = !rerender;
        const box = T.h("div", { class: "set-section" });

        if (C.oauthPending && C.oauthPending.kind === kind) {
            startOauthPoll(kind, refresh);
            box.append(
                T.h("div", { class: "oauth-pending" }, [
                    T.h("div", { class: "set-desc", text: t("oauthEnterCode") }),
                    T.h("div", { class: "oauth-code-row" }, [
                        T.h("span", { class: "oauth-code", text: C.oauthPending.userCode }),
                        T.h(
                            "button",
                            {
                                class: "btn-icon",
                                "aria-label": t("copy"),
                                onclick() {
                                    T.copyText(C.oauthPending.userCode).then((ok) => {
                                        if (ok) T.toast.show("info", t("copied"));
                                    });
                                },
                            },
                            [T.icon("copy")],
                        ),
                    ]),
                    T.h("a", {
                        class: "btn primary oauth-open",
                        href: C.oauthPending.deviceUrl,
                        target: "_blank",
                        rel: "noopener noreferrer",
                        text: t("oauthOpenPage"),
                    }),
                    T.h("div", { class: "oauth-foot" }, [
                        T.h("div", { class: "oauth-wait" }, [T.h("span", { class: "spin quiet" }), T.h("span", { text: t("oauthPending") })]),
                        T.h("button", {
                            class: "btn ghost",
                            text: t("cancel"),
                            onclick() {
                                T.api.cancelOauth(kind).catch(() => {
                                    /* 취소 요청이 실패해도 대기 중인 로그인은 만료되면 사라진다 */
                                });
                                C.oauthPending = null;
                                stopOauthPoll();
                                refresh();
                            },
                        }),
                    ]),
                ]),
            );
            return box;
        }

        const account = T.h("div", { class: "set-control" }, [T.h("div", { class: "set-desc", text: t("oauthChecking") })]);
        const row = T.h("div", { class: "set-row" }, [T.h("div", { class: "set-label", text: t("oauthAccount") }), account]);
        box.append(row);

        T.api
            .authStatus()
            .then((st) => {
                const loggedIn = Boolean(st?.[kind]);
                const loginLabel = loggedIn ? t("oauthRelogin") : t("oauthLogin");
                const login = async () => {
                    if (loggedIn) {
                        const ok = await T.confirm({
                            title: t("oauthReloginConfirmTitle"),
                            text: t("oauthReloginConfirmText"),
                            confirmLabel: t("oauthRelogin"),
                            danger: true,
                        });
                        if (!ok) return;
                    }
                    T.api
                        .startOauth(kind)
                        .then((flow) => {
                            if (!flow?.userCode || !flow.deviceUrl) throw new Error(t("oauthFailed"));
                            C.oauthPending = { kind, userCode: flow.userCode, deviceUrl: flow.deviceUrl };
                            refresh();
                        })
                        .catch((err) => {
                            T.toast.show("error", T.api.errorText(err, t("oauthFailed")));
                        });
                };
                account.replaceChildren(
                    T.h("div", { class: `key-state${loggedIn ? "" : " off"}` }, [
                        T.h("span", { class: "key-dot" }),
                        T.h("span", { text: loggedIn ? t("oauthLoggedIn") : t("oauthNotLoggedIn") }),
                    ]),
                    ...(inSettings ? [] : [T.h("button", { class: `btn${loggedIn ? " ghost" : " primary"}`, text: loginLabel, onclick: login })]),
                );
                if (inSettings) row.after(C.actionRow(loginLabel, login));
            })
            .catch(() => {
                account.replaceChildren(T.h("div", { class: "set-desc", text: t("offlineNote") }));
            });
        return box;
    }

    function cliLoginSection(rerender) {
        const refresh = rerender || refreshProfiles;
        const inSettings = !rerender;
        const box = T.h("div", { class: "set-section" });

        if (C.cliLoginPending) {
            const code = T.h("input", { class: "input", type: "text", "aria-label": t("claudeLoginCode"), placeholder: t("claudeLoginCode") });
            const submit = T.h("button", {
                class: "btn primary",
                text: t("claudeLoginSubmit"),
                onclick() {
                    if (!code.value.trim()) return;
                    submit.disabled = true;
                    T.api
                        .submitClaudeLoginCode(code.value.trim())
                        .catch((err) => T.toast.show("error", T.api.errorText(err, t("oauthFailed"))))
                        .finally(() => {
                            submit.disabled = false;
                        });
                },
            });
            box.append(
                T.h("div", { class: "oauth-pending" }, [
                    T.h("div", { class: "set-desc", text: t("claudeLoginSteps") }),
                    T.h("a", {
                        class: "btn primary oauth-open",
                        href: C.cliLoginPending.url,
                        target: "_blank",
                        rel: "noopener noreferrer",
                        text: t("oauthOpenPage"),
                    }),
                    T.h("div", { class: "oauth-code-row fill" }, [code, submit]),
                    T.h("div", { class: "oauth-foot" }, [
                        T.h("div", { class: "oauth-wait" }, [T.h("span", { class: "spin quiet" }), T.h("span", { text: t("oauthPending") })]),
                        T.h("button", {
                            class: "btn ghost",
                            text: t("cancel"),
                            onclick() {
                                T.api.cancelClaudeLogin().catch(() => {
                                    /* 취소 요청이 실패해도 대기 중인 로그인은 시간이 지나면 끝남 */
                                });
                                C.cliLoginPending = null;
                                refresh();
                            },
                        }),
                    ]),
                ]),
            );
            return box;
        }

        const account = T.h("div", { class: "set-control" }, [T.h("div", { class: "set-desc", text: t("oauthChecking") })]);
        const row = T.h("div", { class: "set-row" }, [T.h("div", { class: "set-label", text: t("oauthAccount") }), account]);
        const hint = T.h("div", { class: "set-desc", text: t("claudeLoginHint") });
        box.append(row, hint);

        T.api
            .claudeAuthStatus()
            .then((st) => {
                const loggedIn = Boolean(st?.loggedIn);
                const loginLabel = loggedIn ? t("oauthRelogin") : t("oauthLogin");
                const who = [st?.email, st?.plan].filter(Boolean).join(", ");
                if (loggedIn && who) hint.before(T.h("div", { class: "set-desc account-who", text: who }));
                const login = () => {
                    T.api
                        .startClaudeLogin()
                        .then((flow) => {
                            if (!flow?.url) throw new Error(t("oauthFailed"));
                            C.cliLoginPending = { url: flow.url };
                            refresh();
                        })
                        .catch((err) => {
                            T.toast.show("error", T.api.errorText(err, t("oauthFailed")));
                        });
                };
                account.replaceChildren(
                    T.h("div", { class: `key-state${loggedIn ? "" : " off"}` }, [
                        T.h("span", { class: "key-dot" }),
                        T.h("span", { text: loggedIn ? t("oauthLoggedIn") : t("oauthNotLoggedIn") }),
                    ]),
                    ...(inSettings ? [] : [T.h("button", { class: `btn${loggedIn ? " ghost" : " primary"}`, text: loginLabel, onclick: login })]),
                );
                if (inSettings) row.after(C.actionRow(loginLabel, login));
            })
            .catch(() => {
                account.replaceChildren(T.h("div", { class: "set-desc", text: t("offlineNote") }));
            });
        return box;
    }

    function buildModelAdvanced(sec, s) {
        sec.append(
            T.h("div", { class: "set-row" }, [
                T.h("div", { class: "set-label", text: t("compressOnModelChange") }),
                C.switchEl(s.compressOnModelChange, (v) => C.put({ compressOnModelChange: v }), t("compressOnModelChange")),
            ]),
            T.h("div", { class: "set-desc", text: t("compressOnModelChangeDesc") }),
        );

        const compressing = Boolean(s.sessionsCompressing);
        const compressRow = C.actionRow(compressing ? t("compressing") : t("compressAllNow"), async () => {
            const ok = await T.confirm({
                title: t("compressAllConfirmTitle"),
                text: t("compressAllNowDesc"),
                confirmLabel: t("compressAllConfirmButton"),
            });
            if (!ok) return;
            compressRow.disabled = true;
            compressRow.querySelector(".act-label").textContent = t("compressing");
            T.api
                .compressAllSessions()
                .then((r) => {
                    const n = Number(r?.compressed) || 0;
                    const f = Number(r?.failed) || 0;
                    if (f) T.toast.show("warn", t("compressAllPartial", { n, f }));
                    else if (!n) T.toast.show("info", t("compressAllNone"));
                    else T.toast.show("info", t("compressAllDone", { n }));
                })
                .catch((err) => {
                    T.toast.show("error", T.api.errorText(err, t("compressAllFailed")));
                });
        });
        compressRow.disabled = compressing;
        sec.append(compressRow, T.h("div", { class: "set-desc", text: t("compressAllNowDesc") }));

        const restartRow = C.actionRow(
            t("restartAllNow"),
            async () => {
                const ok = await T.confirm({
                    title: t("restartAllConfirmTitle"),
                    text: t("restartAllNowDesc"),
                    confirmLabel: t("restartAllConfirmButton"),
                    danger: true,
                });
                if (!ok) return;
                restartRow.disabled = true;
                restartRow.querySelector(".act-label").textContent = t("restarting");
                T.api
                    .restartAllSessions()
                    .then((r) => {
                        const n = Number(r?.restarted) || 0;
                        const f = Number(r?.failed) || 0;
                        if (f) T.toast.show("warn", t("restartAllPartial", { n, f }));
                        else if (!n) T.toast.show("info", t("restartAllNone"));
                        else T.toast.show("info", t("restartAllDone", { n }));
                    })
                    .catch((err) => T.toast.show("error", T.api.errorText(err, t("restartAllFailed"))))
                    .finally(() => {
                        restartRow.disabled = false;
                        restartRow.querySelector(".act-label").textContent = t("restartAllNow");
                    });
            },
            { danger: true },
        );
        restartRow.disabled = compressing;
        sec.append(restartRow, T.h("div", { class: "set-desc", text: t("restartAllNowDesc") }));
    }

    C.stopOauthPoll = stopOauthPoll;
    C.oauthSection = oauthSection;
    C.cliLoginSection = cliLoginSection;
    C.buildModelAdvanced = buildModelAdvanced;
})(window.Taby);
