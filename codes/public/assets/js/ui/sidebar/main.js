((T) => {
    "use strict";

    T.sidebarCtx ??= {};
    const C = T.sidebarCtx;
    const { state } = T;
    const tabsEl = document.getElementById("folderTabs");
    const addBtn = document.getElementById("btnAddBot");

    function init() {
        T.ctxmenu.attach(addBtn, () => T.chatInfo.newMenuItems());
        let addTouch = false;
        addBtn.addEventListener("pointerdown", (e) => {
            addTouch = e.pointerType === "touch";
        });
        let renderQueued = false;
        const scheduleRender = () => {
            if (renderQueued) return;
            renderQueued = true;
            const run = () => {
                renderQueued = false;
                C.render();
            };
            if (window.requestAnimationFrame) requestAnimationFrame(run);
            else setTimeout(run, 0);
        };
        addBtn.addEventListener("click", () => {
            const items = T.chatInfo.newMenuItems();
            if (addTouch) T.ctxmenu.open({ source: addBtn, touch: true, items });
            else T.ctxmenu.open({ anchor: addBtn, items });
        });
        state.on("bots", () => {
            C.render();
            C.hydratePreviews();
        });
        state.on("folders", C.render);
        state.on("current", C.render);
        state.on("conversations", () => {
            C.render();
            C.hydratePreviews();
        });
        state.on("status", scheduleRender);
        let deltaTimer = null;
        state.on("delta", () => {
            if (deltaTimer) return;
            deltaTimer = setTimeout(() => {
                deltaTimer = null;
                scheduleRender();
            }, 400);
        });
        state.on("user_message", scheduleRender);
        state.on("pending", scheduleRender);
        state.on("turn_done", scheduleRender);
        state.on("settings", scheduleRender);
        state.on("conn", C.renderConn);
        state.on("todos", scheduleRender);
        T.i18n.onChange(C.syncMobileNavigation);

        if (tabsEl && window.ResizeObserver) new ResizeObserver(() => C.placeTabIndicator(false)).observe(tabsEl);

        C.initFolderSwipe();
        C.initTouchDefer();
        C.initResize();
        C.renderConn();
        C.render();
    }

    T.sidebar = {
        init,
        hydrate: C.hydratePreviews,
        showChat: (options) => C.setMobileChat(true, options),
        showList: C.showMobileList,
        syncRoute: C.render,
        expand: C.expandSidebar,
        reloadPrefs: C.reloadPrefs,
    };
})(window.Taby);
