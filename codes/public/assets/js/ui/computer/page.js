/* tabyBot 웹 클라이언트: 컴퓨터 화면의 라우팅과 페이지 뼈대. */
((T) => {
    "use strict";

    T.computerCtx ??= {};
    const C = T.computerCtx;
    const t = (k, p) => T.i18n.t(k, p);

    C.page = undefined; // #computerPage

    let built = false;

    // 터미널을 붙일 에이전트(id 또는 uuid). 채팅에서 고른 에이전트를 따라가지 않는다.
    C.termAgent = null;

    C.activeTab = "screen";

    let statusChecked = false;

    /* ── 공통 ─────────────────────────────────────────────── */
    // 컴퓨터 스페이스가 보이고 있는가. 숨겨도 화면과 연결은 살아 있다.
    function isOpen() {
        return T.spaces?.space?.() === "computer";
    }

    /* ── DOM 빌드 ─────────────────────────────────────────── */
    C.els = {};

    function build() {
        if (built) return;
        built = true;
        C.page.replaceChildren();

        // 탭과 상태는 판 헤더(#cmpHeader) 안에 있다(index.html). 여기서는 그 자리에 붙인다.
        const status = document.getElementById("cmpStatus");
        const tabScreen = T.h("button", {
            class: "cp-tab",
            role: "tab",
            text: "Firefox",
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
            text: "Terminal",
            onclick: () => setTab("terminal"),
        });
        const tabs = document.getElementById("cmpTabs");
        tabs?.replaceChildren(tabScreen, tabFiles, tabTerm);

        /* 화면 탭: 화면 안에 브라우저 주소창이 있으므로 별도 URL 바는 두지 않는다 */
        // 모바일용: 공유 화면에 키를 보낼 가상 키보드 입력기. canvas는 tabindex라
        // 가상키보드가 안 뜨므로 숨은 textarea를 대신 포커스한다.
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
                // 버튼으로 포커스가 옮겨가면 mousedown 단계에서 kbdInput blur가 먼저
                // 발생해 data-on이 리셋되고 이어지는 click이 다시 켠다(토글 불가).
                onpointerdown: (e) => e.preventDefault(),
                onmousedown: (e) => e.preventDefault(),
                onclick: () => {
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
        // 조작 모드 전환: 트랙패드(상대 커서) ↔ 직접 터치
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
        // 브라우저 창 전환: 프로필과 탭마다 창이 따로 떠서 (0,0)에 겹치므로, 고른 창을 맨 앞으로 올린다.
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
                onclick: () => void openWindowMenu(winBtn, winTouch),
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

        /* 파일 탭: Finder처럼 위치 목록 + 상세 목록 + 미리보기(ui/computer/files/) */
        const filePane = T.compFiles.create();

        /* 터미널 탭 */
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
            tabs,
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
            cursor: cursorEl,
            screenStage,
            termKeys,
        };

        // 숨은 키보드 입력기: input=인쇄 문자, keydown=특수키.
        // 한글 IME는 조합이 끝난 글자만 보내야 하고, 조합 중에 textarea를 비우면 조합이 깨진다.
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
        C.setTouchMode(C.touchMode); // 아이콘·커서 표시 초기화
    }

    /* ── 브라우저 창 전환 ─────────────────────────────────── */
    async function raiseWindow(user, tabId) {
        try {
            await T.api.computerRaiseWindow(user, tabId);
        } catch {
            T.toast.show("error", t("computerWindowFailed"));
        }
    }

    // 브라우저 창은 하나다. 탭마다 누가 열었는지(사용자/에이전트)를 붙여 하위 메뉴로 고른다.
    async function openWindowMenu(btn, touch) {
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

    /* ── 파일 탭: 화면은 ui/computer/files/가 맡는다 ────────── */
    C.pendingFilePath = null;
    C.pendingRoute = null;

    // 주소 파라미터: c=탭(files|terminal), p=폴더, t=1(휴지통). 화면 탭은 기본값이다.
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
            if (pending) T.compFiles?.show(pending);
            else T.compFiles?.route?.(route || {});
            if (o.url !== false) writeRoute("replace");
            return;
        }
        if (o.url !== false) writeRoute("replace");
        if (!C.termAgent) return;
        if (tab === "screen") {
            C.connectScreen();
        } else {
            C.focusTermOnReady = true;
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
        // 첫 자식은 안내 텍스트 노드로 유지한다(뒤에 버튼이 붙어 있을 수 있음).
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
