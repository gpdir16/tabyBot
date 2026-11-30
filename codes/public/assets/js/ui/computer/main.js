/* tabyBot 웹 클라이언트: 컴퓨터 스페이스 열기/닫기와 초기화.
   컴퓨터는 봇의 컴퓨터 한 대다(화면, 파일, 터미널). 에이전트와 묶이지 않는다:
   에이전트는 터미널을 붙일 때만 쓰고(C.termAgent), 채팅에서 다른 에이전트를 골라도 이 판은 그대로다.
   헤더(#cmpHeader)와 탭 자리도 이 판의 것이다(index.html). */
((T) => {
    "use strict";

    T.computerCtx ??= {};
    const C = T.computerCtx;
    const { state } = T;
    const t = (k, p) => T.i18n.t(k, p);

    /* ── 페이지 오픈/클로즈 ────────────────────────────────── */
    // 컴퓨터 판의 내용을 준비한다. 스페이스를 바꾸는 일은 ui/spaces가 한다.
    // opt: { agent(터미널을 붙일 에이전트), tab, filePath }
    function open(opt) {
        const o = opt || {};
        C.build();
        // 터미널을 붙일 에이전트: 처음 한 번만 정하고, 그 뒤로는 채팅 선택을 따라가지 않는다.
        if (o.agent) C.termAgent = o.agent;
        else if (!C.termAgent) C.termAgent = state.state.currentId || state.state.bots?.[0]?.uuid || null;
        T.sidebar?.syncRoute?.();
        C.els.status.textContent = "";
        document.title = `${t("computer")} · tabyBot`;
        if (o.filePath) {
            C.activeTab = "files";
            C.pendingFilePath = String(o.filePath);
        } else if (o.tab === "files" || o.tab === "terminal" || o.tab === "screen") {
            C.activeTab = o.tab;
        }
        C.drawn = true;
        C.checkStatus();
        C.setTab(C.activeTab || "screen");
        focusPage();
    }

    // 이미 페이지 안의 입력 요소(터미널/URL 입력)에 포커스가 있으면 뺏지 않는다.
    // 빼앗으면 모바일에서 열린 가상 키보드가 닫힌다.
    function focusPage() {
        const ae = document.activeElement;
        if (ae && C.page.contains(ae) && ae !== C.page) return;
        C.page.focus({ preventScroll: true });
    }

    function close() {
        T.spaces.go("chat");
    }

    // 스페이스를 떠난다: 입력 포커스만 뗀다. 화면 스트림과 터미널은 끊지 않는다(돌아오면 그 자리에서 이어진다).
    function park() {
        if (!C.page) return;
        if (C.page.contains(document.activeElement)) document.activeElement.blur();
        if (C.els.kbdInput) {
            C.els.kbdInput.dataset.on = "";
            C.els.kbdInput.value = "";
        }
        C.els.kbdBtn?.classList.remove("active");
    }

    // 대화에서 파일 경로를 눌렀을 때: 컴퓨터 스페이스를 파일 탭으로 연다.
    function openFile(path) {
        if (C.isOpen()) {
            C.openFilesAt(path);
            return;
        }
        T.spaces.go("computer", { tab: "files", filePath: path });
    }

    function init() {
        C.page = document.getElementById("computerPage");
        if (!C.page) return;
        // 판 헤더의 뒤로 버튼은 채팅으로 돌아간다.
        // 채팅 헤더의 컴퓨터 버튼은 컴퓨터 스페이스를 연다.
    }

    T.computerUI = {
        init,
        open,
        close,
        park,
        openFile,
        isOpen: C.isOpen,
    };

    C.open = open;
    C.close = close;
    C.park = park;
    C.init = init;
})(window.Taby);
