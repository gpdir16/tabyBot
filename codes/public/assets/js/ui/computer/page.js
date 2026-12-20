((T) => {
    "use strict";

    T.computerCtx ??= {};
    const C = T.computerCtx;
    const t = (k, p) => T.i18n.t(k, p);

    C.page = undefined;

    let built = false;

    C.termAgent = null;

    C.activeTab = "screen";

    C.control = false;

    let statusChecked = false;

    function isOpen() {
        return T.spaces?.space?.() === "computer";
    }

    C.els = {};

    function build() {
        if (built) return;
        built = true;
        C.page.replaceChildren();

        const status = document.getElementById("cmpStatus");
        const tabScreen = T.h("button", {
            class: "cp-tab",
            role: "tab",
            text: t("computerBrowser"),
            onclick: () => setTab("screen"),
        });
        const tabFiles = T.h("button", {
            class: "cp-tab",
            role: "tab",
            text: t("computerFiles"),
            onclick: () => setTab("files"),
        });
        const tabTerm = T.h("button", {
            class: "cp-tab",
            role: "tab",
            text: t("computerTerminal"),
            onclick: () => setTab("terminal"),
        });
        const tabs = document.getElementById("cmpTabs");
        tabs?.replaceChildren(tabScreen, tabFiles, tabTerm);
        const controlBtn = T.h(
            "button",
            {
                class: "cp-control",
                type: "button",
                "aria-pressed": "false",
                "aria-label": t("computerTakeControl"),
                onclick: () => C.setControl(!C.control),
            },
            [
                T.h("span", { class: "cp-control-take", text: t("computerTakeControl") }),
                T.h("span", { class: "cp-control-done", text: t("computerReleaseControl") }),
            ],
        );
        const controls = T.h("div", { class: "cp-controls" }, [controlBtn]);
        tabs?.after(controls);

        const kbdInput = T.h("textarea", {
            class: "cp-kbd",
            "aria-label": t("computerKeyboard"),
            autocomplete: "off",
            autocorrect: "off",
            autocapitalize: "off",
            spellcheck: "false",
            enterkeyhint: "send",
        });
        const kbdBtn = T.h(
            "button",
            {
                class: "btn-icon cp-tool cp-kbdbtn",
                "data-tip": t("computerKeyboard"),
                "aria-label": t("computerKeyboard"),
                onpointerdown: (e) => e.preventDefault(),
                onmousedown: (e) => e.preventDefault(),
                onclick: () => {
                    if (!C.canControl()) return;
                    if (kbdInput.dataset.on === "1") {
                        kbdInput.dataset.on = "";
                        kbdInput.blur();
                    } else {
                        kbdInput.dataset.on = "1";
                        kbdInput.focus({ preventScroll: true });
                    }
                    kbdBtn.classList.toggle("active", kbdInput.dataset.on === "1");
                },
            },
            [T.icon("keyboard")],
        );
        const modeBtn = T.h(
            "button",
            {
                class: "btn-icon cp-tool cp-modebtn",
                onpointerdown: (e) => e.preventDefault(),
                onmousedown: (e) => e.preventDefault(),
                onclick: () => C.setTouchMode(C.touchMode === "trackpad" ? "direct" : "trackpad"),
            },
            [T.icon("cursor")],
        );
        let winTouch = false;
        const winBtn = T.h(
            "button",
            {
                class: "btn-icon cp-tool cp-winbtn",
                "data-tip": t("computerWindows"),
                "aria-label": t("computerWindows"),
                onpointerdown: (e) => {
                    winTouch = e.pointerType === "touch";
                    e.preventDefault();
                },
                onmousedown: (e) => e.preventDefault(),
                onclick: () => {
                    if (C.canControl()) void openWindowMenu(winBtn, winTouch);
                },
            },
            [T.icon("monitor")],
        );
        const tools = T.h("div", { class: "cp-tools" }, [winBtn, modeBtn, kbdBtn]);

        C.canvas = T.h("canvas", { class: "cp-canvas", tabindex: "0", role: "application", "aria-label": t("computerScreen") });
        const startBtn = T.h("button", { class: "btn cp-start", text: t("computerStartScreen"), onclick: () => C.startScreen() });
        C.screenMsg = T.h("div", { class: "cp-msg hidden" }, [startBtn]);
        const cursorEl = T.h("div", { class: "cp-cursor" }, [T.icon("cursor")]);
        const screenStage = T.h("div", { class: "cp-stage" }, [C.canvas, C.screenMsg, kbdInput, cursorEl, tools]);
        const screenPane = T.h("div", { class: "cp-pane cp-screen" }, [screenStage]);

        const filePane = T.compFiles.create();

        const restartBtn = T.h("button", { class: "btn-icon cp-tool", title: t("computerRestart"), onclick: () => C.restartTerminal() }, [
            T.icon("refresh"),
        ]);
        C.termMsg = T.h("div", { class: "cp-msg hidden" });
        const termHost = T.h("div", { class: "cp-termhost" });
        const termKeys = C.buildTermKeys();
        const termPane = T.h("div", { class: "cp-pane cp-terminal" }, [
            T.h("div", { class: "cp-stage" }, [termHost, C.termMsg, T.h("div", { class: "cp-tools" }, [restartBtn])]),
            T.h("div", { class: "cp-termkeyswrap" }, [termKeys]),
        ]);

        C.page.append(screenPane, filePane, termPane);
        C.els = {
            status,
            tabScreen,
            tabFiles,
            tabTerm,
            screenPane,
            filePane,
            termPane,
            termHost,
            startBtn,
            kbdInput,
            kbdBtn,
            modeBtn,
            winBtn,
            restartBtn,
            controlBtn,
            cursor: cursorEl,
            screenStage,
        };

        let composing = false;
        const sendTyped = () => {
            const v = kbdInput.value;
            kbdInput.value = "";
            if (v) C.sendScreen({ type: "type", text: v });
        };
        kbdInput.addEventListener("compositionstart", () => {
            composing = true;
        });
        kbdInput.addEventListener("compositionend", (e) => {
            composing = false;
            const v = kbdInput.value || e.data || "";
            kbdInput.value = "";
            if (v) C.sendScreen({ type: "type", text: v });
        });
        kbdInput.addEventListener("input", (e) => {
            if (composing || e.isComposing) return;
            sendTyped();
        });
        kbdInput.addEventListener("keydown", (e) => {
            if (composing || e.isComposing) return; // 조합 중에는 IME가 키를 처리한다
            const sym = C.KEYMAP[e.key];
            if (sym) {
                C.sendScreen({ type: "key", key: sym, ctrl: e.ctrlKey, alt: e.altKey, shift: e.shiftKey, meta: e.metaKey });
                e.preventDefault();
            }
        });
        kbdInput.addEventListener("blur", () => {
            if (kbdInput.dataset.on === "1") {
                kbdInput.dataset.on = "";
                kbdBtn.classList.remove("active");
            }
        });

        C.bindScreenInput(C.canvas);
        C.setTouchMode(C.touchMode);
    }

    async function raiseWindow(user, tabId) {
        try {
            await T.api.computerRaiseWindow(user, tabId);
        } catch {
            T.toast.show("error", t("computerWindowFailed"));
        }
    }

    async function openWindowMenu(btn, touch) {
        if (!C.canControl()) return;
        let profiles = [];
        try {
            profiles = (await T.api.computerWindows()).profiles || [];
        } catch {
            T.toast.show("error", t("computerWindowFailed"));
            return;
        }
        if (!profiles.length) {
            T.toast.show("info", t("computerNoWindows"));
            return;
        }
        const tabLabel = (tab) => {
            const title = tab.title || tab.url || tab.tabId;
            const owner = tab.owner === "user" ? t("computerOwnerUser") : tab.ownerName || "";
            return owner ? `${owner}: ${title}` : title;
        };
        const items = profiles.map((p) => {
            const name = p.name ? `${p.name} (${p.user})` : t("computerWindows");
            if (p.tabs.length === 1) {
                const tab = p.tabs[0];
                return { label: p.name ? `${name}: ${tabLabel(tab)}` : tabLabel(tab), onSelect: () => void raiseWindow(p.user, tab.tabId) };
            }
            return { label: name, children: p.tabs.map((tab) => ({ label: tabLabel(tab), onSelect: () => void raiseWindow(p.user, tab.tabId) })) };
        });
        if (touch) T.ctxmenu.open({ source: btn, touch: true, items });
        else T.ctxmenu.open({ anchor: btn, items });
    }

    C.pendingFilePath = null;
    C.pendingRoute = null;

    function routeFromUrl() {
        const q = new URLSearchParams(location.search);
        const tab = q.get("c");
        return {
            tab: tab === "files" || tab === "terminal" ? tab : "screen",
            path: q.get("p") || "",
            trash: q.get("t") === "1",
        };
    }

    function writeRoute(mode) {
        if (T.spaces?.space?.() !== "computer") return;
        const params = new URLSearchParams(location.search);
        const keys = ["c", "p", "t"];
        const before = keys.map((k) => params.get(k) || "").join("\u0000");
        keys.forEach((k) => {
            params.delete(k);
        });
        const tab = C.activeTab || "screen";
        if (tab !== "screen") params.set("c", tab);
        if (tab === "files") {
            const files = T.compFiles?.state;
            if (files?.mode === "trash") params.set("t", "1");
            else if (files?.dir) params.set("p", files.dir);
        }
        if (before === keys.map((k) => params.get(k) || "").join("\u0000")) return;
        const qs = params.toString();
        const url = `${location.pathname}${qs ? `?${qs}` : ""}`;
        if (mode === "push") T.util.pushUrl(url);
        else T.util.replaceUrl(url);
    }

    function pickTab(o) {
        if (o.filePath) {
            C.activeTab = "files";
            C.pendingFilePath = String(o.filePath);
            C.pendingRoute = null;
            return;
        }
        if (o.tab === "files" || o.tab === "terminal" || o.tab === "screen") {
            C.activeTab = o.tab;
            C.pendingRoute = null;
            return;
        }
        if (o.restore) {
            const tab = C.activeTab || "screen";
            const files = T.compFiles?.state;
            const route = { tab, path: "", trash: false };
            if (tab === "files" && files) {
                if (files.mode === "trash") route.trash = true;
                else if (files.dir) route.path = files.dir;
            }
            C.activeTab = tab;
            C.pendingRoute = route;
            return;
        }
        const route = routeFromUrl();
        C.activeTab = route.tab;
        C.pendingRoute = route;
    }

    function openFilesAt(path) {
        C.pendingFilePath = String(path || "");
        setTab("files");
    }

    function setTab(tab, opt) {
        const o = opt || {};
        C.activeTab = tab;
        C.els.tabScreen.classList.toggle("active", tab === "screen");
        C.els.tabFiles.classList.toggle("active", tab === "files");
        C.els.tabTerm.classList.toggle("active", tab === "terminal");
        C.els.tabScreen.setAttribute("aria-selected", tab === "screen" ? "true" : "false");
        C.els.tabFiles.setAttribute("aria-selected", tab === "files" ? "true" : "false");
        C.els.tabTerm.setAttribute("aria-selected", tab === "terminal" ? "true" : "false");
        C.els.screenPane.classList.toggle("hidden", tab !== "screen");
        C.els.filePane.classList.toggle("hidden", tab !== "files");
        C.els.termPane.classList.toggle("hidden", tab !== "terminal");
        if (tab === "files") {
            const pending = C.pendingFilePath;
            const route = C.pendingRoute;
            C.pendingFilePath = null;
            C.pendingRoute = null;
            if (pending) T.compFiles?.show?.(pending);
            else if (route) T.compFiles?.route?.(route);
            else if (!T.compFiles?.state?.loaded) T.compFiles?.route?.({});
            if (o.url !== false) writeRoute("replace");
            return;
        }
        if (o.url !== false) writeRoute("replace");
        if (tab === "screen") {
            C.connectScreen();
        } else if (C.termAgent) {
            C.focusTermOnReady = C.canControl();
            C.connectTerminal();
        }
    }

    function wsUrl(path, params) {
        const proto = location.protocol === "https:" ? "wss:" : "ws:";
        const q = new URLSearchParams(params || {});
        const tk = T.api.getToken();
        if (tk) q.set("token", tk);
        const qs = q.toString();
        return `${proto}//${location.host}${path}${qs ? `?${qs}` : ""}`;
    }

    function setMsg(el, text) {
        if (el.firstChild?.nodeType !== 3) el.prepend(document.createTextNode(""));
        el.firstChild.textContent = text;
        el.classList.toggle("hidden", !text);
    }

    function errorText(code) {
        if (code === "docker_only") return t("computerDockerOnly");
        if (code === "camofox_missing") return t("computerNoCamofox");
        if (code === "terminal_disabled") return t("computerTermDisabled");
        return t("computerError", { e: code || "" });
    }

    async function checkStatus() {
        if (statusChecked) return;
        statusChecked = true;
        try {
            const r = await T.api.computerStatus();
            if (r && r.docker === false) {
                C.showScreenMsg(t("computerDockerOnly"), false);
                setMsg(C.termMsg, t("computerDockerOnly"));
                C.els.status.textContent = t("computerDockerOnly");
            } else if (r && r.terminal === false) {
                setMsg(C.termMsg, t("computerTermDisabled"));
            }
        } catch {
            // 상태 조회에 실패해도 연결 시도는 계속한다
        }
    }

    C.canControl = () => C.control;

    C.setControl = (on) => {
        const next = Boolean(on);
        if (C.control && !next) C.cancelScreenInput?.();
        C.control = next;
        const els = C.els;
        if (els.controlBtn) {
            els.controlBtn.setAttribute("aria-pressed", next ? "true" : "false");
            els.controlBtn.setAttribute("aria-label", t(next ? "computerReleaseControl" : "computerTakeControl"));
        }
        els.kbdBtn?.toggleAttribute("disabled", !next);
        els.winBtn?.toggleAttribute("disabled", !next);
        els.restartBtn?.toggleAttribute("disabled", !next);
        els.screenPane?.classList.toggle("ro", !next);
        if (!next && els.kbdInput) {
            els.kbdInput.dataset.on = "";
            els.kbdInput.value = "";
            if (document.activeElement === els.kbdInput) els.kbdInput.blur();
            els.kbdBtn?.classList.remove("active");
        }
        C.applyTerminalControl?.();
        T.compFiles?.setReadOnly?.(!next);
    };

    C.isOpen = isOpen;
    C.build = build;
    C.setTab = setTab;
    C.pickTab = pickTab;
    C.writeRoute = writeRoute;
    C.openFilesAt = openFilesAt;
    C.wsUrl = wsUrl;
    C.setMsg = setMsg;
    C.errorText = errorText;
    C.checkStatus = checkStatus;
})(window.Taby);
