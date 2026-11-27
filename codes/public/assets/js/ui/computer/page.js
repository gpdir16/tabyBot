/* tabyBot 웹 클라이언트: 컴퓨터 화면의 라우팅과 페이지 뼈대. */
((T) => {
    "use strict";

    T.computerCtx ??= {};
    const C = T.computerCtx;
    const t = (k, p) => T.i18n.t(k, p);

    C.page = undefined; // #computerPage

    let built = false;

    C.openUuid = null;

    C.openBot = null;

    C.pushed = false;

    C.activeTab = "screen";

    let statusChecked = false;

    /* ── 라우트 ───────────────────────────────────────────── */
    function routeFromPath() {
        const m = /^\/c\/([0-9a-f-]{36})$/.exec(location.pathname || "");
        return m ? { uuid: m[1] } : null;
    }

    function pathFor(uuid) {
        return `/c/${uuid}`;
    }

    function isOpen() {
        return !!C.page && !C.page.hidden;
    }

    // 봇 헤더를 클릭하면 이 경로로 간다. 설정 open()과 같은 push 패턴.
    function navigate(uuid) {
        if (!uuid) return;
        C.open({ uuid });
    }

    /* ── DOM 빌드 ─────────────────────────────────────────── */
    C.els = {};

    function build() {
        if (built) return;
        built = true;
        C.page.replaceChildren();

        const backBtn = T.h(
            "button",
            {
                class: "btn-icon cp-back",
                "data-tip": t("back"),
                "aria-label": t("back"),
                onclick: () => C.close(),
            },
            [T.icon("chevron-left")],
        );
        const status = T.h("span", { class: "cp-status" });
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
        const tabs = T.h("div", { class: "cp-tabs", role: "tablist" }, [tabScreen, tabFiles, tabTerm]);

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

        /* 파일 탭: 컨테이너 안의 폴더·파일 목록과 미리보기 */
        const fileUp = T.h(
            "button",
            {
                class: "btn-icon cp-tool",
                "data-tip": t("computerFilesUp"),
                "aria-label": t("computerFilesUp"),
                onclick: () => {
                    if (C.fileParent) void loadFiles(C.fileParent);
                },
            },
            [T.icon("arrow-left")],
        );
        const filePathInput = T.h("input", {
            class: "cp-filepath",
            type: "text",
            spellcheck: "false",
            autocomplete: "off",
            "aria-label": t("computerFilesPath"),
            placeholder: t("computerFilesPath"),
            onkeydown(e) {
                e.stopPropagation();
                if (e.key === "Enter") void loadFiles(e.target.value);
            },
        });
        const fileRefresh = T.h(
            "button",
            {
                class: "btn-icon cp-tool",
                "data-tip": t("computerFilesRefresh"),
                "aria-label": t("computerFilesRefresh"),
                onclick: () => void loadFiles(filePathInput.value || C.fileDir || ""),
            },
            [T.icon("refresh")],
        );
        const fileList = T.h("div", { class: "cp-filelist", role: "list" });
        const fileView = T.h("div", { class: "cp-fileview hidden" });
        const fileMsg = T.h("div", { class: "cp-msg hidden" });
        const filePane = T.h("div", { class: "cp-pane cp-files" }, [
            T.h("div", { class: "cp-filebar" }, [fileUp, filePathInput, fileRefresh]),
            T.h("div", { class: "cp-filebody" }, [fileList, fileView]),
            fileMsg,
        ]);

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

        /* 헤더는 채팅과 같은 #header 요소를 쓴다. open()에서 backBtn/status/tabs를 주입한다 */
        C.page.append(screenPane, filePane, termPane);
        C.els = {
            backBtn,
            status,
            tabs,
            tabScreen,
            tabFiles,
            tabTerm,
            screenPane,
            filePane,
            termPane,
            fileList,
            fileView,
            fileMsg,
            filePathInput,
            fileUp,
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

    /* ── 파일 탭 ──────────────────────────────────────────── */
    let fileSeq = 0;
    let previewSeq = 0;

    C.fileDir = null;
    C.fileParent = null;
    C.pendingFilePath = null;

    function renderFileRows(entries) {
        const list = C.els.fileList;
        list.replaceChildren();
        if (!entries.length) {
            list.append(T.h("div", { class: "cp-fileempty", text: t("computerFilesEmpty") }));
            return;
        }
        for (const e of entries) {
            const row = T.h(
                "button",
                {
                    type: "button",
                    class: "cp-file-row",
                    role: "listitem",
                    dataset: { path: e.path },
                    onclick() {
                        if (e.kind === "dir") void loadFiles(e.path);
                        else void showFile(e);
                    },
                },
                [
                    T.icon(e.kind === "dir" ? "folder" : "file", "icon-sm"),
                    T.h("span", { class: "cp-file-name", text: e.name }),
                    e.kind === "file" ? T.h("span", { class: "cp-file-size", text: T.util.formatSize(e.size) }) : null,
                ],
            );
            list.append(row);
        }
    }

    async function showFile(entry) {
        const seq = ++previewSeq;
        const view = C.els.fileView;
        view.classList.remove("hidden");
        for (const el of C.els.fileList.children) el.classList.toggle("on", el.dataset?.path === entry.path);
        view.replaceChildren(
            T.h("div", { class: "cp-fileview-head" }, [
                T.h("span", { class: "cp-file-name", text: entry.name || entry.path }),
                T.h("a", {
                    class: "cp-filedl",
                    href: T.api.containerFileHref(entry.path),
                    download: entry.name || "",
                    text: t("computerFilesDownload"),
                }),
            ]),
        );
        if (/\.(png|jpe?g|gif|webp)$/i.test(entry.name || "")) {
            view.append(T.h("img", { class: "cp-fileimage", src: T.api.containerFileHref(entry.path, true), alt: entry.name || "" }));
            return;
        }
        const note = T.h("div", { class: "cp-filenote", text: t("computerFilesLoading") });
        view.append(note);
        try {
            const r = await T.api.containerFileText(entry.path);
            if (seq !== previewSeq) return;
            if (r?.binary) {
                note.textContent = t("computerFilesBinary");
                return;
            }
            note.remove();
            view.append(T.h("pre", { class: "cp-filetext", text: String(r?.text ?? "") }));
            if (r?.truncated) view.append(T.h("div", { class: "cp-filenote", text: t("computerFilesTruncated") }));
        } catch (err) {
            if (seq !== previewSeq) return;
            note.textContent = T.api.errorText(err, t("computerFilesFailed"));
        }
    }

    async function loadFiles(rawPath) {
        if (!C.els.fileList) return;
        const seq = ++fileSeq;
        previewSeq++;
        C.setMsg(C.els.fileMsg, t("computerFilesLoading"));
        try {
            const r = await T.api.containerFiles(rawPath);
            if (seq !== fileSeq) return;
            C.fileDir = r?.path || null;
            C.fileParent = r?.parent || null;
            C.els.filePathInput.value = r?.path || "";
            C.els.fileView.classList.add("hidden");
            C.els.fileView.replaceChildren();
            if (r?.kind === "file") {
                C.els.fileList.replaceChildren();
                C.setMsg(C.els.fileMsg, "");
                await showFile({ path: r.path, name: r.name, size: r.size, kind: "file" });
                return;
            }
            renderFileRows(Array.isArray(r?.entries) ? r.entries : []);
            C.setMsg(C.els.fileMsg, "");
        } catch (err) {
            if (seq !== fileSeq) return;
            C.setMsg(C.els.fileMsg, T.api.errorText(err, t("computerFilesFailed")));
        }
    }

    function openFilesAt(path) {
        C.pendingFilePath = String(path || "");
        setTab("files");
    }

    function setTab(tab) {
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
        if (!C.openBot && !C.openUuid) return;
        if (tab === "screen") {
            C.connectScreen();
        } else if (tab === "files") {
            const pending = C.pendingFilePath;
            C.pendingFilePath = null;
            if (pending || !C.fileDir) void loadFiles(pending ?? "");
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

    C.routeFromPath = routeFromPath;
    C.pathFor = pathFor;
    C.isOpen = isOpen;
    C.navigate = navigate;
    C.build = build;
    C.setTab = setTab;
    C.openFilesAt = openFilesAt;
    C.loadFiles = loadFiles;
    C.wsUrl = wsUrl;
    C.setMsg = setMsg;
    C.errorText = errorText;
    C.checkStatus = checkStatus;
})(window.Taby);
