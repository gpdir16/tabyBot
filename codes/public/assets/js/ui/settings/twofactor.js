/* tabyBot 웹 클라이언트: 설정 > 계정의 인증 앱(2단계 인증) 창. */
((T) => {
    "use strict";

    T.settingsCtx ??= {};
    const C = T.settingsCtx;
    const { state } = T;
    const t = (k, v) => T.i18n.t(k, v);

    function errorLine() {
        const el = T.h("p", { class: "onb-error", role: "alert" });
        return {
            el,
            set(text) {
                el.textContent = text || "";
            },
        };
    }

    function copyButton(text) {
        return T.h("button", {
            type: "button",
            class: "btn ghost",
            text: t("copy"),
            onclick: async () => {
                const ok = await T.copyText(text);
                T.toast.show(ok ? "info" : "error", ok ? t("copied") : t("clipboardBlocked"));
            },
        });
    }

    function groupSecret(secret) {
        return String(secret || "")
            .replace(/(.{4})/g, "$1 ")
            .trim();
    }

    T.windows.define("s.totp", () => {
        let setup = null;
        let error = "";
        return {
            title: () => t("securityTotp"),
            gone: () => !state.state.account?.hasAccount,
            build(body, win) {
                const enabled = Boolean(state.state.account?.twoFactor?.totp);
                const sec = T.h("div", { class: "set-section" });
                body.append(sec);
                const err = errorLine();
                err.set(error);

                if (setup) {
                    sec.append(T.h("div", { class: "field-label", text: t("securityTotpScan") }));
                    sec.append(T.h("div", { class: "set-desc", text: t("securityTotpScanDesc") }));
                    const qrBox = T.h("div", { class: "qr-box" });
                    try {
                        qrBox.append(T.qr.svg(setup.otpauth, { label: t("securityTotpQr") }));
                        sec.append(qrBox);
                    } catch {
                        qrBox.remove();
                    }
                    sec.append(
                        C.fieldOf(
                            t("securityTotpSecret"),
                            T.h("div", { class: "set-row" }, [
                                T.h("code", { class: "secret-value", text: groupSecret(setup.secret) }),
                                copyButton(setup.secret),
                            ]),
                            t("securityTotpSecretDesc"),
                        ),
                    );
                    const code = C.accountInput("text", t("securityTotpCode"), "one-time-code");
                    code.inputMode = "numeric";
                    sec.append(C.fieldOf(t("securityTotpCode"), code));
                    sec.append(err.el);
                    C.headAction(t("securityEnable"), async () => {
                        error = "";
                        err.set("");
                        const value = code.value.trim();
                        if (!value) {
                            err.set(t("authRequired"));
                            code.focus();
                            return;
                        }
                        try {
                            const r = await T.api.accountTotpEnable({ code: value });
                            if (state.state.account) state.state.account.twoFactor = r.twoFactor;
                            setup = null;
                            T.windows.refresh((w) => w.kind === "s.account");
                            void win.close({ force: true });
                            T.toast.show("info", t("securityTotpEnabled"));
                        } catch (e) {
                            error = T.onboarding.authErrorText(e);
                            err.set(error);
                            if (e?.payload?.error === "setup_expired") {
                                setup = null;
                                win.rebuild();
                            }
                        }
                    });
                    return;
                }

                if (enabled) {
                    sec.append(T.h("div", { class: "field-label", text: t("securityTotpOn") }));
                    sec.append(T.h("div", { class: "set-desc", text: t("securityTotpOnDesc") }));
                    const password = C.accountInput("password", t("authCurrentPassword"), "current-password");
                    sec.append(C.fieldOf(t("authCurrentPassword"), password));
                    sec.append(err.el);
                    sec.append(T.h("hr", { class: "divider" }));
                    const disable = C.actionRow(
                        t("securityDisable"),
                        async () => {
                            if (!password.value) {
                                error = t("authRequired");
                                err.set(error);
                                password.focus();
                                return;
                            }
                            const ok = await T.confirm({
                                title: t("securityTotpDisableTitle"),
                                text: t("securityTotpDisableText"),
                                confirmLabel: t("securityDisable"),
                                danger: true,
                            });
                            if (!ok) return;
                            error = "";
                            err.set("");
                            disable.row.disabled = true;
                            try {
                                const r = await T.api.accountTotpDisable({ password: password.value });
                                if (state.state.account) state.state.account.twoFactor = r.twoFactor;
                                T.windows.refresh((w) => w.kind === "s.account");
                                void win.close({ force: true });
                                T.toast.show("info", t("securityTotpDisabled"));
                            } catch (e) {
                                disable.row.disabled = false;
                                error = T.onboarding.authErrorText(e);
                                err.set(error);
                            }
                        },
                        { danger: true, own: true },
                    );
                    sec.append(disable);
                    return;
                }

                sec.append(T.h("div", { class: "field-label", text: t("securityTotpAdd") }));
                sec.append(T.h("div", { class: "set-desc", text: t("securityTotpAddDesc") }));
                const password = C.accountInput("password", t("authCurrentPassword"), "current-password");
                sec.append(C.fieldOf(t("authCurrentPassword"), password));
                sec.append(err.el);
                C.headAction(t("next"), async () => {
                    error = "";
                    err.set("");
                    if (!password.value) {
                        err.set(t("authRequired"));
                        password.focus();
                        return;
                    }
                    try {
                        setup = await T.api.accountTotpStart({ password: password.value });
                        win.rebuild();
                    } catch (e) {
                        error = T.onboarding.authErrorText(e);
                        err.set(error);
                    }
                });
            },
        };
    });
})(window.Taby);
