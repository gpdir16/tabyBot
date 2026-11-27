/* tabyBot 웹 클라이언트: 설정 > 브라우저 탭("s.browser").
   모두가 함께 쓰는 브라우저 프로필(로그인, 쿠키), 다운로드, 추적 파일의 크기를 보여 주고 비운다.
   탭 수와 실행 여부는 브라우저에서 직접 읽고, GUI로 탭을 닫아도 몇 초 안에 반영한다. */
((T) => {
    "use strict";

    T.settingsCtx ??= {};
    const C = T.settingsCtx;
    const t = (k, v) => T.i18n.t(k, v);

    function buildBrowser(body) {
        const root = T.h("div", { class: "set-section" });
        body.append(root);
        let data = null;
        let failed = false;
        let runningVal = null;
        let tabsVal = null;

        async function load() {
            failed = false;
            try {
                data = await T.api.browserData();
            } catch {
                failed = true;
            }
            render();
        }

        // target: tabs | downloads | traces | profile | all
        async function clear(target, ask) {
            if (ask && !(await T.confirm({ title: t(ask.title), text: t(ask.text), confirmLabel: t(ask.confirm || "browserClear"), danger: true })))
                return;
            try {
                data = await T.api.browserClear(target);
                T.toast.show("success", t("browserCleared"));
            } catch (err) {
                T.toast.show("error", T.api.errorText(err, t("saveFailed")));
            }
            render();
        }

        // 탭 수와 실행 여부만 몇 초마다 다시 읽는다. GUI로 탭을 닫거나 브라우저 창을 닫아도 바로 반영된다.
        async function refreshLive() {
            if (!root.isConnected) {
                clearInterval(timer);
                window.removeEventListener("focus", onFocus);
                return;
            }
            if (!data) return;
            try {
                const live = await T.api.browserTabs();
                if (!live) return;
                data.running = live.running;
                data.tabs = live.tabs;
                if (runningVal) runningVal.textContent = live.running ? t("browserRunningYes") : t("browserRunningNo");
                if (tabsVal) tabsVal.textContent = String(live.tabs ?? 0);
            } catch {
                // 다음 주기에 다시 시도한다
            }
        }

        function render() {
            root.replaceChildren();
            runningVal = null;
            tabsVal = null;
            root.append(C.fieldLabel(t("browserStatus")));
            if (failed) {
                root.append(T.h("div", { class: "set-desc", text: t("offlineNote") }));
            } else if (!data) {
                root.append(T.h("div", { class: "set-desc", text: t("loading") }));
            } else {
                // 이 탭은 서버 응답을 기다렸다가 그리므로 창의 groupRows가 행을 묶어 주지 못한다.
                // 다른 설정 탭과 같은 카드 모양이 되도록 여기서 직접 set-group에 담는다.
                const runningRow = C.valueRow(t("browserRunning"), data.running ? t("browserRunningYes") : t("browserRunningNo"));
                const tabsRow = C.valueRow(t("browserTabs"), String(data.tabs ?? 0));
                runningVal = runningRow.querySelector(".nav-val");
                tabsVal = tabsRow.querySelector(".nav-val");
                root.append(T.h("div", { class: "set-group" }, [C.valueRow(t("browserProfile"), data.profile), runningRow, tabsRow]));
                root.append(
                    C.fieldLabel(t("browserStorage")),
                    T.h("div", { class: "set-group" }, [
                        C.valueRow(t("browserStorageProfile"), T.util.formatSize(data.sizes?.profile || 0)),
                        C.valueRow(t("browserStorageDownloads"), T.util.formatSize(data.sizes?.downloads || 0)),
                    ]),
                );
                root.append(
                    C.fieldLabel(t("browserManage")),
                    T.h("div", { class: "set-group" }, [
                        C.actionRow(
                            t("browserClearTabs"),
                            () => void clear("tabs", { title: "browserClearTabs", text: "browserClearTabsDesc", confirm: "browserClose" }),
                        ),
                        C.actionRow(
                            t("browserClearDownloads"),
                            () => void clear("downloads", { title: "browserClearDownloads", text: "browserClearDownloadsDesc" }),
                        ),
                        C.actionRow(t("browserRefresh"), () => void load()),
                    ]),
                    T.h("div", { class: "set-group" }, [
                        C.actionRow(
                            t("browserClearProfile"),
                            () => void clear("profile", { title: "browserClearProfile", text: "browserClearProfileDesc" }),
                            { danger: true },
                        ),
                        C.actionRow(t("browserClearAll"), () => void clear("all", { title: "browserClearAll", text: "browserClearAllDesc" }), {
                            danger: true,
                        }),
                    ]),
                    T.h("div", { class: "set-desc", text: t("browserClearDesc") }),
                );
            }
        }

        const onFocus = () => void refreshLive();
        window.addEventListener("focus", onFocus);
        const timer = setInterval(() => {
            if (document.visibilityState === "visible") void refreshLive();
        }, 5_000);
        void load();
    }

    C.defineTab("browser", { build: buildBrowser });
})(window.Taby);
