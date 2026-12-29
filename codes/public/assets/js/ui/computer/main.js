((T) => {
    "use strict";

    T.computerCtx ??= {};
    const C = T.computerCtx;
    const { state } = T;
    const t = (k, p) => T.i18n.t(k, p);

    let active = false;

    function open(opt) {
        const o = opt || {};
        const reopening = active;
        active = true;
        C.build();
        if (!reopening) C.setControl(false);
        if (o.agent) C.termAgent = o.agent;
        else if (!C.termAgent) C.termAgent = state.state.currentId || state.state.bots?.[0]?.uuid || null;
        T.sidebar?.syncRoute?.();
        C.els.status.textContent = "";
        document.title = `${t("computer")} · tabyBot`;
        C.pickTab(o);
        C.checkStatus();
        C.setTab(C.activeTab || "screen", { url: false });
        if (o.restore) C.writeRoute("replace");
        focusPage();
    }

    function focusPage() {
        const ae = document.activeElement;
        if (ae && C.page.contains(ae) && ae !== C.page) return;
        C.page.focus({ preventScroll: true });
    }

    function park() {
        if (!C.page) return;
        active = false;
        C.setControl(false);
        if (C.page.contains(document.activeElement)) document.activeElement.blur();
        if (C.els.kbdInput) {
            C.els.kbdInput.dataset.on = "";
            C.els.kbdInput.value = "";
        }
        C.els.kbdBtn?.classList.remove("active");
    }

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
        C.loadTouchMode?.();
        T.compFiles?.loadPrefs?.();
    }

    T.computerUI = {
        init,
        open,
        park,
        openFile,
        syncUrl: (mode) => C.writeRoute(mode),
        isOpen: C.isOpen,
        reloadPrefs: () => {
            C.loadTouchMode?.();
            T.compFiles?.loadPrefs?.();
        },
        preload: () => {
            C.build();
        },
    };
})(window.Taby);
