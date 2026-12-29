((T) => {
    "use strict";
    const { state } = T;
    const t = (k, v) => T.i18n.t(k, v);
    const host = document.getElementById("spaceHost");
    const bar = document.querySelector("#spaces .space-bar");

    const defs = [];
    const byId = new Map();
    const buttons = new Map();
    const connDot = T.h("span", { class: "conn-dot", id: "connDot", hidden: true });
    let current = null;
    let activating = 0;

    function define(def) {
        byId.set(def.id, def);
        defs.push(def);
        if (bar) {
            const btn = T.h("button", { type: "button", class: "space", dataset: { space: def.id } }, [T.icon(def.icon)]);
            if (def.conn) {
                btn.dataset.conn = "";
                btn.append(connDot);
            }
            btn.addEventListener("click", () => activate(def.id, {}, { restore: true }));
            const search = bar.querySelector("#btnSearch");
            if (search) bar.insertBefore(btn, search);
            else bar.append(btn);
            buttons.set(def.id, btn);
        }
        return def;
    }

    function paneOf(id) {
        return host?.querySelector(`.pane[data-pane="${id}"]`) || null;
    }

    function currentDef() {
        return byId.get(current) || null;
    }

    function space() {
        return current || "chat";
    }

    function moveDock(def) {
        const wrap = document.getElementById("composerWrap");
        const dock = def?.dock ? document.getElementById(def.dock) : null;
        if (wrap && dock && wrap.parentElement !== dock) dock.append(wrap);
    }

    function setActive(id) {
        current = id;
        for (const def of defs) {
            paneOf(def.id)?.toggleAttribute("data-active", def.id === id);
        }
        document.body.dataset.space = id;
        const def = byId.get(id);
        if (def?.id === "chat") T.chat?.refreshHeader?.();
        else if (def) document.title = `${t(def.label)} · tabyBot`;
        moveDock(def);
        T.windows?.spaceChanged?.(id);
    }

    function activate(id, opt = {}, o = {}) {
        const def = byId.get(id);
        if (!def) return;
        activating += 1;
        try {
            const prev = currentDef();
            const switching = !!prev && prev.id !== id;
            if (switching) prev.leave?.(opt);
            if (o.writeUrl !== false) {
                const path = def.path?.(opt) || "/";
                if (path !== location.pathname) {
                    if (o.push) T.util.pushUrl(path);
                    else T.util.replaceUrl(path);
                }
            }
            setActive(id);
            def.enter?.(opt, { switching, restore: Boolean(o.restore) });
            T.composer?.syncMode?.();
            sync();
        } finally {
            activating -= 1;
        }
    }

    function go(id, opt) {
        activate(id, opt || {}, { writeUrl: true, push: !!opt?.push });
    }

    function prebuildFromPath() {
        const def = defs.find((d) => d.match(location.pathname || "/")) || defs[0];
        if (!def) return;
        setActive(def.id);
        sync();
    }

    function syncFromPath() {
        const def = defs.find((d) => d.match(location.pathname || "/")) || defs[0];
        if (!def) return null;
        activate(def.id, {}, { writeUrl: false });
        const path = def.path?.() || "/";
        if (def.id !== "chat" && location.pathname !== path) T.util.replaceUrl(path);
        return def;
    }

    function spaceOfPath(pathname) {
        const def = defs.find((d) => d.match(pathname || "/"));
        return def ? def.id : "chat";
    }

    function ownsWindow(id, spaceId) {
        const s = String(id);
        const i = s.indexOf(":");
        const kind = i < 0 ? s : s.slice(0, i);
        const arg = i < 0 ? null : s.slice(i + 1);
        if (kind === "photo" && arg) return ownsWindow(arg, spaceId);
        return !!byId.get(spaceId)?.windowKinds?.includes(kind.split(".")[0]);
    }

    function noteUrl() {
        sync();
    }

    function sync() {
        for (const [id, btn] of buttons) {
            const def = byId.get(id);
            const on = id === current;
            btn.classList.toggle("active", on);
            if (on) btn.setAttribute("aria-current", "page");
            else btn.removeAttribute("aria-current");
            if (!btn.dataset.tip) {
                const label = t(def.label);
                btn.dataset.tip = label;
                btn.setAttribute("aria-label", label);
            }
        }
    }

    function setBadge(id, on) {
        buttons.get(id)?.classList.toggle("has-badge", Boolean(on));
    }

    function watchHeight() {
        const navEl = document.getElementById("spaces");
        if (!navEl) return;
        const mobileMq = window.matchMedia?.("(max-width: 860px)");
        const setHeight = () => {
            const h = !mobileMq || mobileMq.matches ? navEl.offsetHeight : 0;
            document.documentElement.style.setProperty("--spaces-h", `${h}px`);
            T.app?.syncComposerHeight?.();
        };
        let raf = 0;
        const schedule = () => {
            if (raf) return;
            raf = requestAnimationFrame(() => {
                raf = 0;
                setHeight();
            });
        };
        new ResizeObserver(schedule).observe(navEl);
        mobileMq?.addEventListener?.("change", schedule);
        window.addEventListener("resize", schedule, { passive: true });
        setHeight();
    }

    let chatView = "list";

    const CHAT_PATH = () => {
        const cur = state.state.currentId;
        if (cur && state.chatByUuid(cur)) return `/a/${encodeURIComponent(cur)}`;
        return "/";
    };

    define({
        id: "chat",
        label: "chats",
        icon: "chat",
        main: true,
        match: (p) => !/^\/(t|c|s)(\/|$)/.test(p || ""),
        path: () => (window.matchMedia("(max-width: 860px)").matches ? "/" : CHAT_PATH()),
        windowKinds: ["i", "photo"],
        dock: "composerDock",
        enter: (_opt, o) => T.app?.enterChat?.(undefined, { instant: true, view: o?.switching ? chatView : "list" }),
        leave: () => {
            T.viewer?.close();
            chatView = document.body.classList.contains("mobile-chat") ? "chat" : "list";
        },
    });

    define({
        id: "todos",
        label: "todos",
        icon: "list",
        main: true,
        match: (p) => /^\/t(\/|$)/.test(p || ""),
        path: () => "/t",
        windowKinds: ["t"],
        dock: "todosDock",
        enter: () => {
            const m = /^\/t\/(.*?)\/?$/.exec(location.pathname || "");
            T.todosUI?.open?.({ id: m?.[1] && m[1] !== "new" ? m[1] : null });
        },
        leave: () => T.todosUI?.park?.(),
    });

    define({
        id: "computer",
        label: "computer",
        icon: "monitor",
        main: true,
        match: (p) => /^\/c(\/|$)/.test(p || ""),
        path: () => "/c",
        windowKinds: [],
        enter: (opt, ctx) => {
            const m = /^\/c\/([0-9a-f-]{36})$/.exec(location.pathname || "");
            const opts = { ...(m ? { agent: m[1] } : {}), ...(opt || {}) };
            if (ctx?.restore && !opts.tab && !opts.filePath) opts.restore = true;
            T.computerUI?.open?.(opts);
        },
        leave: () => T.computerUI?.park?.(),
    });

    define({
        id: "settings",
        label: "settings",
        icon: "settings",
        conn: true,
        match: (p) => /^\/s(\/|$)/.test(p || ""),
        path: () => "/s",
        windowKinds: ["s"],
        enter: () => T.settingsUI?.openList?.(),
    });

    function init() {
        watchHeight();
        state.on("current", sync);
        state.on("windows", () => {
            sync();
            if (activating) return;
            const def = currentDef();
            if (def?.id === "settings" && !T.windows.count(def.id)) def.enter?.();
        });
        window.addEventListener("popstate", sync);
        window.addEventListener("pageshow", sync);
        T.i18n.onChange?.(() => {
            for (const [id, btn] of buttons) {
                const label = t(byId.get(id).label);
                btn.dataset.tip = label;
                btn.setAttribute("aria-label", label);
            }
            sync();
        });
        sync();
    }

    function hasMain(id) {
        return !!byId.get(id || current)?.main;
    }

    T.spaces = { init, define, go, syncFromPath, prebuildFromPath, space, spaceOfPath, ownsWindow, noteUrl, paneOf, hasMain, setBadge };
})(window.Taby);
