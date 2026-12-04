/* tabyBot 웹 클라이언트: 설정 > 계정 탭("s.account")과 이름·비밀번호 편집 창("s.creds:username|password"). */
((T) => {
    "use strict";

    T.settingsCtx ??= {};
    const C = T.settingsCtx;
    const { state } = T;
    const t = (k, v) => T.i18n.t(k, v);

    // 계정 정보는 상태 이벤트가 없다. 바꾼 뒤에는 계정 창들을 직접 다시 그린다.
    const refreshAccount = () => T.windows.refresh((w) => w.kind === "s.account" || w.kind === "s.creds", { force: true });

    function errorLine() {
        const err = T.h("p", { class: "onb-error hidden", role: "alert" });
        const setErr = (msg) => {
            err.textContent = msg || "";
            err.classList.toggle("hidden", !msg);
        };
        return { err, setErr };
    }

    function buildAccount(body, win) {
        const acct = state.state.account || {};
        const sec = T.h("div", { class: "set-section" });
        const { err, setErr } = errorLine();
        body.append(sec);
        if (!acct.hasAccount) {
            // 아직 계정이 없다. 만들면 다음 접속부터 로그인이 필요해진다.
            const editor = T.h("div", { class: "agent-editor" });
            const u = C.accountInput("text", t("authUsername"), "username");
            const p = C.accountInput("password", t("authPassword"), "new-password");
            const c = C.accountInput("password", t("authPasswordConfirm"), "new-password");
            editor.append(
                T.h("p", { class: "set-desc", text: t("authNoAccountDesc") }),
                C.accountField(t("authUsername"), u),
                C.accountField(t("authPassword"), p),
                C.accountField(t("authPasswordConfirm"), c),
                err,
            );
            C.headAction(t("authCreate"), async () => {
                const username = u.value.trim();
                if (!username || !p.value) {
                    setErr(t("authRequired"));
                    return;
                }
                if (p.value !== c.value) {
                    setErr(t("authPasswordMismatch"));
                    return;
                }
                try {
                    const r = await T.api.accountSetup({ username, password: p.value });
                    T.api.setToken(r.token);
                    T.notifications?.syncAuth?.();
                    state.state.account = { ...state.state.account, hasAccount: true, authed: true, username: r.username };
                    T.toast.show("info", t("authCreated"));
                    refreshAccount();
                } catch (e) {
                    setErr(T.onboarding.authErrorText(e));
                }
            });
            C.trackForm(editor);
            sec.append(editor);
            return;
        }

        // 저장된 계정 정보: 바꿀 수 있는 항목은 누르면 편집 창이 열리는 행이다.
        const loc = { ko: "ko-KR", ja: "ja-JP" }[T.i18n.getLang()] || "en-US";
        const edit = (which) => () => win.open(`s.creds:${which}`);
        sec.append(C.navRow(t("authUsername"), acct.username, edit("username")));
        if (acct.createdAt) {
            const d = new Date(acct.createdAt);
            if (!Number.isNaN(d))
                sec.append(C.valueRow(t("authCreatedAt"), T.time.format(d, { year: "numeric", month: "long", day: "numeric" }, loc)));
        }
        if (typeof acct.sessionCount === "number") sec.append(C.valueRow(t("authSessions"), t("authSessionCount", { n: acct.sessionCount })));
        sec.append(C.navRow(t("authPassword"), "••••••••", edit("password")));
        sec.append(C.navRow(t("securityTotp"), acct.twoFactor?.totp ? t("securityOn") : t("securityOff"), () => win.open("s.totp")));

        // 확인을 받고 서버 세션을 끊은 뒤 이 브라우저의 로그인 상태를 정리한다.
        const signOutRow = ({ label, title, text, confirmLabel = label }, call) => {
            const item = C.actionRow(
                label,
                async () => {
                    const ok = await T.confirm({ title, text, confirmLabel, danger: true });
                    if (!ok) return;
                    item.row.disabled = true;
                    // 로그아웃한 기기로 알림이 가지 않게 이 기기의 알림 구독을 먼저 해제한다(세션이 살아 있을 때).
                    await T.notifications?.dropPush?.();
                    try {
                        await call();
                    } catch {
                        // 로그아웃 요청이 실패해도 이 브라우저의 로그인 상태는 정리한다
                    }
                    T.api.setToken("");
                    // 로그아웃한 브라우저에 대화 캐시를 남기지 않는다.
                    state.clearSnapshot();
                    T.notifications?.syncAuth?.();
                    state.state.account = { hasAccount: true, authed: false, username: null };
                    T.app?.handleUnauthorized?.();
                },
                { danger: true, own: true },
            );
            return item;
        };
        sec.append(
            signOutRow({ label: t("authLogout"), title: t("authLogoutConfirmTitle"), text: t("authLogoutConfirmText") }, () => T.api.accountLogout()),
        );
        sec.append(
            signOutRow(
                {
                    label: t("authLogoutAll"),
                    title: t("authLogoutAllConfirmTitle"),
                    text: t("authLogoutAllConfirmText"),
                    confirmLabel: t("authLogoutAllConfirm"),
                },
                () => T.api.accountLogoutAll(),
            ),
        );
    }

    // 이름·비밀번호 편집 창. 둘 다 현재 비밀번호로 본인을 확인한다. 저장하면 닫힌다.
    T.windows.define("s.creds", (which) =>
        which === "username" || which === "password"
            ? {
                  title: () => t(which === "password" ? "authPassword" : "authUsername"),
                  // 계정이 없어졌으면(로그아웃 등) 닫는다.
                  gone: () => !state.state.account?.hasAccount,
                  build(body, win) {
                      const sec = T.h("div", { class: "set-section" });
                      sec.append(credsForm(which, win));
                      body.append(sec);
                  },
              }
            : null,
    );

    function credsForm(which, win) {
        const acct = state.state.account || {};
        const { err, setErr } = errorLine();
        const editor = T.h("div", { class: "agent-editor" });
        const cur = C.accountInput("password", t("authCurrentPassword"), "current-password");
        let validate, makePayload;
        if (which === "username") {
            const u = C.accountInput("text", t("authUsername"), "username");
            u.value = acct.username || "";
            editor.append(C.accountField(t("authUsername"), u), C.accountField(t("authCurrentPassword"), cur));
            validate = () => (!u.value.trim() || !cur.value ? t("authRequired") : null);
            makePayload = () => ({ currentPassword: cur.value, username: u.value.trim() });
        } else {
            const np = C.accountInput("password", t("authNewPassword"), "new-password");
            const nc = C.accountInput("password", t("authPasswordConfirm"), "new-password");
            editor.append(
                C.accountField(t("authCurrentPassword"), cur),
                C.accountField(t("authNewPassword"), np),
                C.accountField(t("authPasswordConfirm"), nc),
            );
            validate = () => (!cur.value || !np.value || !nc.value ? t("authRequired") : np.value !== nc.value ? t("authPasswordMismatch") : null);
            makePayload = () => ({ currentPassword: cur.value, password: np.value });
        }
        editor.append(err);
        C.headAction(t("save"), async () => {
            const v = validate();
            if (v) {
                setErr(v);
                return;
            }
            try {
                const r = await T.api.accountUpdate(makePayload());
                // 비밀번호를 바꾸면 서버가 알림 구독을 모두 지우므로 이 기기는 다시 구독한다.
                T.notifications?.syncAuth?.();
                state.state.account = {
                    ...state.state.account,
                    hasAccount: true,
                    authed: true,
                    username: r.account?.username || acct.username,
                };
                T.toast.show("info", t("authSaved"));
                void win.close({ force: true });
                refreshAccount();
            } catch (e) {
                setErr(T.onboarding.authErrorText(e));
            }
        });
        C.trackForm(editor);
        return editor;
    }

    C.defineTab("account", { on: [], build: buildAccount });
})(window.Taby);
