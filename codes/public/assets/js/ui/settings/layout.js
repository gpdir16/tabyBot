((T) => {
    "use strict";

    T.settingsCtx ??= {};
    const C = T.settingsCtx;
    const t = (k, v) => T.i18n.t(k, v);

    const NAV = [
        [
            { id: "local", label: "localSettings", icon: "monitor", color: "#8e8e93" },
            { id: "notices", label: "notices", icon: "bell", color: "#ff453a" },
        ],
        [
            { id: "general", label: "general", icon: "settings", color: "#8e8e93" },
            { id: "migration", label: "migrationTab", icon: "workspace", color: "#ff9f0a" },
            { id: "generation", label: "generationPolicy", icon: "text-select", color: "#5e5ce6" },
            { id: "storage", label: "storageTab", icon: "disk", color: "#32ade6" },
            { id: "folders", label: "folders", icon: "folder", color: "#0a84ff" },
        ],
        [
            { id: "model", label: "modelsTab", icon: "cpu", color: "#bf5af2" },
            { id: "account", label: "account", icon: "person", color: "#30d158" },
            { id: "efficiency", label: "efficiency", icon: "gauge", color: "#32ade6" },
        ],
        [
            { id: "selfimprovement", label: "selfImprovement", icon: "sparkles", color: "#ff9f0a" },
            { id: "skills", label: "skills", icon: "book", color: "#40c8e0" },
            { id: "mcp", label: "mcpTab", icon: "plug", color: "#636366" },
            { id: "secrets", label: "secretsTab", icon: "lock", color: "#ff375f" },
        ],
    ];

    function navItem({ id, label, tile, onclick }) {
        const button = T.h("button", { type: "button", class: "sp-item", dataset: id ? { settingsTab: id } : {}, onclick }, [
            tile,
            T.h("span", { class: "sp-item-label", text: label }),
            T.icon("chevron", "sp-item-chev"),
        ]);
        if (id === "migration" && !T.migrationNotice?.needed?.()) button.hidden = true;
        return button;
    }

    function buildNav(body, win) {
        const groups = NAV.map((items) =>
            T.h(
                "div",
                { class: "sp-nav-group" },
                items.map((x) =>
                    navItem({
                        id: x.id,
                        label: t(x.label),
                        tile: T.h("span", { class: "sp-tile sym", style: `--tile:${x.color}` }, [T.icon(x.icon)]),
                        onclick: () => win.open(`s.${x.id}`),
                    }),
                ),
            ),
        );
        const agents = C.agentList().map((a) =>
            navItem({
                label: a.name || "?",
                tile: T.avatarFace(T.h("span", { class: "sp-tile round" }), a),
                onclick: () => win.open(`s.agent:${a.id}`),
            }),
        );
        body.append(
            T.h("nav", { class: "sp-nav", "aria-label": t("settings") }, [
                ...groups,
                T.h("div", { class: "sp-nav-head", text: t("agents") }),
                T.h("div", { class: "sp-nav-group" }, agents),
            ]),
        );
    }

    T.windows.define("s", () => ({
        title: () => t("settings"),
        on: ["bots", "settings"],
        build: buildNav,
        noClose: true,
    }));

    function defineTab(tab, spec) {
        const item = NAV.flat().find((x) => x.id === tab);
        T.windows.define(`s.${tab}`, (arg, data) => {
            if (arg != null) return spec.item ? spec.item(arg, data) : null;
            return { title: () => t(item.label), on: spec.on || ["settings"], build: spec.build, onClose: spec.onClose };
        });
    }

    function noneOpen(pred) {
        return !T.windows.list().some(pred);
    }

    function typingIn(win) {
        const ae = document.activeElement;
        return !!ae && win.el.contains(ae) && /^(INPUT|TEXTAREA|SELECT)$/.test(ae.tagName);
    }

    C.defineTab = defineTab;
    C.noneOpen = noneOpen;
    C.typingIn = typingIn;
    C.tabItems = () => NAV.flat().map((x) => ({ id: x.id, label: t(x.label), icon: x.icon }));
})(window.Taby);
