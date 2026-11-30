/* tabyBot 웹 클라이언트: 설정 > 저장공간 탭("s.storage").
   서버 디스크를 항목별로 보여 주고, 에이전트가 함께 쓰는 브라우저 데이터와 이 브라우저의 로컬 캐시를 관리한다.
   파일(업로드·보낸 파일 포함)은 지우지 않는다. 지우는 것은 브라우저 데이터와 로컬 캐시뿐이고, 둘 다 확인을 받는다. */
((T) => {
    "use strict";

    T.settingsCtx ??= {};
    const C = T.settingsCtx;
    const t = (k, v) => T.i18n.t(k, v);
    const size = (bytes) => T.util.formatSize(bytes || 0) || "0 B";

    // 서버가 돌려주는 항목 키 → 화면 라벨.
    const ITEM_LABELS = {
        session: "storageSession",
        uploads: "storageUploads",
        camofox: "storageBrowserData",
        cache: "storageTemp",
        files: "storageOther",
    };

    // 이 브라우저에만 있는 캐시(스냅샷·턴 페이지). 로그인 토큰과 화면 설정은 건드리지 않는다.
    const SNAPSHOT_KEYS = ["tabybot.snapshot.v1", "tabybot.snapshot.turns.v3", "tabybot.snapshot.turns.v2"];

    function snapshotBytes() {
        let total = 0;
        for (const key of SNAPSHOT_KEYS) {
            try {
                const raw = localStorage.getItem(key);
                if (raw) total += new Blob([raw]).size;
            } catch {
                // 저장소를 쓸 수 없는 환경(사생활 보호 모드 등)은 0으로 둔다
            }
        }
        return total;
    }

    // 값 행들을 담은 그룹. 서버 응답을 기다렸다가 그리므로 창의 groupRows가 묶어 주지 못한다.
    function group(rows) {
        return T.h("div", { class: "set-group" }, rows);
    }

    // 저장공간 화면: 서버 디스크를 항목별로 보여 주고, 이 브라우저의 로컬 캐시를 다룬다.
    // 브라우저 데이터는 디스크 목록의 한 행이고, 누르면 별도 화면("s.storage:browser")에서 다룬다.
    function buildStorage(body, win) {
        const root = T.h("div", { class: "set-section" });
        body.append(root);
        let data = null;
        let failed = false;
        let local = null;

        async function load() {
            failed = false;
            try {
                data = await T.api.storageData();
            } catch {
                failed = true;
            }
            await loadLocal();
            render();
        }

        async function loadLocal() {
            const estimate = await navigator.storage?.estimate?.().catch(() => null);
            const pages = (await T.turnPages?.count?.()) ?? 0;
            local = {
                usage: estimate?.usage ?? null,
                quota: estimate?.quota ?? null,
                snapshot: snapshotBytes(),
                pages,
            };
        }

        // 로컬 캐시만 지운다. 다음 실행 때 서버에서 다시 받아 그린다.
        async function clearLocal() {
            if (!(await T.confirm({ title: t("storageClearCache"), text: t("storageClearCacheDesc"), confirmLabel: t("browserClear") }))) return;
            T.state.clearSnapshot();
            await loadLocal();
            render();
            T.toast.show("success", t("storageCacheCleared"));
        }

        function diskSection() {
            root.append(C.fieldLabel(t("storageDisk")));
            const disk = data.disk;
            if (disk) {
                root.append(
                    group([
                        C.valueRow(t("storageDiskTotal"), size(disk.total)),
                        C.valueRow(t("storageDiskUsed"), size(disk.used)),
                        C.valueRow(t("storageDiskFree"), size(disk.free)),
                    ]),
                );
            }
            const rows = data.items.map((item) => {
                // 브라우저 데이터는 크기만 보여 주고, 자세한 관리(탭, 로그인, 다운로드)는 하위 화면에서 한다.
                if (item.key === "camofox") {
                    return C.navRow(t(ITEM_LABELS.camofox), size(item.size), () => win.open("s.storage:browser"));
                }
                return C.valueRow(t(ITEM_LABELS[item.key] || item.key), size(item.size));
            });
            rows.push(C.valueRow(t("storageTotal"), size(data.total)));
            root.append(group(rows));
        }

        function localSection() {
            root.append(C.fieldLabel(t("storageLocal")));
            const rows = [];
            if (local?.usage != null) rows.push(C.valueRow(t("storageLocalUsage"), size(local.usage)));
            if (local?.quota != null) rows.push(C.valueRow(t("storageLocalQuota"), size(local.quota)));
            rows.push(C.valueRow(t("storageAppCache"), size(local?.snapshot)));
            rows.push(C.valueRow(t("storageTurnPages"), t("storageCount", { n: local?.pages ?? 0 })));
            root.append(group(rows), group([C.actionRow(t("storageClearCache"), () => void clearLocal())]));
        }

        function render() {
            root.replaceChildren();
            if (failed) {
                root.append(T.h("div", { class: "set-desc", text: t("offlineNote") }));
                return;
            }
            if (!data) {
                root.append(T.h("div", { class: "set-desc", text: t("storageWorking") }));
                return;
            }
            diskSection();
            localSection();
        }

        void load();
    }

    // 브라우저 데이터 화면("s.storage:browser"): 프로필, 실행 상태, 탭 수, 용량, 정리 동작.
    // 에이전트들이 함께 쓰는 브라우저라 로그인과 쿠키를 지우면 모두 다시 로그인해야 한다.
    function buildBrowserData(body) {
        const root = T.h("div", { class: "set-section" });
        body.append(root);
        let data = null;
        let failed = false;
        let runningVal = null;
        let tabsVal = null;

        async function load() {
            failed = false;
            try {
                data = await T.api.storageData();
            } catch {
                failed = true;
            }
            render();
        }

        // target: tabs | downloads | profile | all
        async function clear(target, ask) {
            if (ask && !(await T.confirm({ title: t(ask.title), text: t(ask.text), confirmLabel: t(ask.confirm || "browserClear"), danger: true })))
                return;
            try {
                data = await T.api.storageClear(target);
                T.toast.show("success", t("storageCleared"));
            } catch (err) {
                T.toast.show("error", T.api.errorText(err, t("saveFailed")));
            }
            render();
        }

        // 탭 수와 실행 여부만 몇 초마다 다시 읽는다. GUI로 탭을 닫거나 창을 닫아도 바로 반영된다.
        async function refreshLive() {
            if (!root.isConnected || !data?.browser) return;
            try {
                const live = await T.api.browserTabs();
                if (!live) return;
                data.browser.running = Boolean(live.running);
                data.browser.tabs = Number(live.tabs || 0);
                if (runningVal) runningVal.textContent = data.browser.running ? t("browserRunningYes") : t("browserRunningNo");
                if (tabsVal) tabsVal.textContent = String(data.browser.tabs);
            } catch {
                // 다음 주기에 다시 시도한다
            }
        }

        function render() {
            root.replaceChildren();
            runningVal = null;
            tabsVal = null;
            if (failed) {
                root.append(T.h("div", { class: "set-desc", text: t("offlineNote") }));
                return;
            }
            if (!data) {
                root.append(T.h("div", { class: "set-desc", text: t("storageWorking") }));
                return;
            }
            const b = data.browser;
            const runningRow = C.valueRow(t("browserRunning"), b.running ? t("browserRunningYes") : t("browserRunningNo"));
            const tabsRow = C.valueRow(t("browserTabs"), String(b.tabs));
            runningVal = runningRow.querySelector(".nav-val");
            tabsVal = tabsRow.querySelector(".nav-val");
            root.append(
                group([C.valueRow(t("browserProfile"), b.profile), runningRow, tabsRow]),
                group([
                    C.valueRow(t("browserStorageProfile"), size(b.sizes?.profile)),
                    C.valueRow(t("browserStorageDownloads"), size(b.sizes?.downloads)),
                    C.valueRow(t("browserStorageTraces"), size(b.sizes?.traces)),
                ]),
                group([
                    C.actionRow(t("browserClearTabs"), () => void clear("tabs", { title: "browserClearTabs", text: "browserClearTabsDesc" })),
                    C.actionRow(
                        t("browserClearDownloads"),
                        () => void clear("downloads", { title: "browserClearDownloads", text: "browserClearDownloadsDesc" }),
                    ),
                    C.actionRow(t("browserRefresh"), () => void load()),
                ]),
                group([
                    C.actionRow(
                        t("browserClearProfile"),
                        () => void clear("profile", { title: "browserClearProfile", text: "browserClearProfileDesc" }),
                        {
                            danger: true,
                        },
                    ),
                    C.actionRow(t("browserClearAll"), () => void clear("all", { title: "browserClearAll", text: "browserClearAllDesc" }), {
                        danger: true,
                    }),
                ]),
                T.h("div", { class: "set-desc", text: t("browserClearDesc") }),
            );
        }

        const onFocus = () => void refreshLive();
        window.addEventListener("focus", onFocus);
        const timer = setInterval(() => {
            if (!root.isConnected) {
                clearInterval(timer);
                window.removeEventListener("focus", onFocus);
                return;
            }
            if (document.visibilityState === "visible") void refreshLive();
        }, 5_000);
        void load();
    }

    C.defineTab("storage", {
        build: buildStorage,
        // 브라우저 데이터 창("s.storage:browser"). 저장공간 화면의 한 행에서만 연다.
        item(arg) {
            if (arg !== "browser") return null;
            return { title: () => t("storageBrowserData"), build: buildBrowserData };
        },
    });
})(window.Taby);
