/* tabyBot 웹 클라이언트: 설정 > 저장공간 탭. */
((T) => {
    "use strict";

    T.settingsCtx ??= {};
    const C = T.settingsCtx;
    const t = (k, v) => T.i18n.t(k, v);
    const size = (bytes) => T.util.formatSize(bytes || 0) || "0 B";

    const ITEM_LABELS = {
        session: "storageSession",
        uploads: "storageUploads",
        camofox: "storageBrowserData",
        cache: "storageTemp",
        files: "storageOther",
    };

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

    function group(rows) {
        return T.h("div", { class: "set-group" }, rows);
    }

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
        item(arg) {
            if (arg !== "browser") return null;
            return { title: () => t("storageBrowserData"), build: buildBrowserData };
        },
    });
})(window.Taby);
