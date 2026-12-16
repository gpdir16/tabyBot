((T) => {
    "use strict";
    T.compFiles ??= {};
    const F = T.compFiles;
    const t = (k, v) => T.i18n.t(k, v);
    F.els ??= {};

    const PLACE_LABELS = {
        home: "filesPlaceHome",
        root: "filesPlaceRoot",
    };
    const PLACE_ICONS = { home: "home", root: "disk" };

    F.build = function build() {
        const el = F.els;
        const wrap = T.h("div", { class: "cp-pane cp-files cf" });
        el.wrap = wrap;

        el.sidePlaces = T.h("div", { class: "cf-side-group" });
        const sideClose = T.h(
            "button",
            {
                class: "btn-icon cf-side-close",
                type: "button",
                "data-tip": t("close"),
                "aria-label": t("close"),
                onclick: () => F.closeSidebar(),
            },
            [T.icon("x")],
        );
        el.side = T.h("aside", { class: "cf-side", "aria-label": t("filesLocations") }, [
            T.h("div", { class: "cf-side-head" }, [sideClose]),
            T.h("div", { class: "cf-side-scroll" }, [el.sidePlaces]),
        ]);
        el.sideScrim = T.h("div", { class: "cf-scrim", onclick: () => F.closeSidebar() });

        el.back = T.h(
            "button",
            { class: "btn-icon cf-tool", type: "button", "data-tip": t("filesBack"), "aria-label": t("filesBack"), onclick: () => F.goBack() },
            [T.icon("chevron-left")],
        );
        el.forward = T.h(
            "button",
            {
                class: "btn-icon cf-tool cf-flip cf-sm-hide",
                type: "button",
                "data-tip": t("filesForward"),
                "aria-label": t("filesForward"),
                onclick: () => F.goForward(),
            },
            [T.icon("chevron-left")],
        );
        el.up = T.h(
            "button",
            { class: "btn-icon cf-tool cf-sm-hide", type: "button", "data-tip": t("filesUp"), "aria-label": t("filesUp"), onclick: () => F.goUp() },
            [T.icon("arrow-up")],
        );
        el.sideToggle = T.h(
            "button",
            {
                class: "btn-icon cf-tool cf-sidetoggle",
                type: "button",
                "data-tip": t("filesShowSidebar"),
                "aria-label": t("filesShowSidebar"),
                onclick: () => F.toggleSidebar(),
            },
            [T.icon("list")],
        );
        el.crumbs = T.h("nav", { class: "cf-crumbs", "aria-label": t("computerFilesPath") });
        el.search = T.h("input", {
            class: "cf-search",
            type: "search",
            placeholder: t("filesSearch"),
            "aria-label": t("filesSearch"),
            autocomplete: "off",
            spellcheck: "false",
            onkeydown(e) {
                e.stopPropagation();
                if (e.key === "Escape") {
                    el.search.value = "";
                    F.state.filter = "";
                    F.renderList();
                    F.renderFoot();
                    el.search.blur();
                }
            },
            oninput(e) {
                F.state.filter = e.target.value;
                F.renderList();
                F.renderFoot();
            },
        });

        el.newFolder = T.h(
            "button",
            {
                class: "btn-icon cf-tool",
                type: "button",
                "data-tip": t("filesNewFolder"),
                "aria-label": t("filesNewFolder"),
                disabled: F.readOnly,
                onclick: () => void F.newFolder(),
            },
            [T.icon("folder-plus")],
        );
        el.upload = T.h(
            "button",
            {
                class: "btn-icon cf-tool",
                type: "button",
                "data-tip": t("filesUpload"),
                "aria-label": t("filesUpload"),
                disabled: F.readOnly,
                onclick: () => el.fileInput.click(),
            },
            [T.icon("upload")],
        );
        el.sort = T.h(
            "button",
            {
                class: "btn-icon cf-tool",
                type: "button",
                "data-tip": t("filesSort"),
                "aria-label": t("filesSort"),
                "aria-haspopup": "menu",
                onclick: () => F.openSortMenu(el.sort),
            },
            [T.icon("list")],
        );
        el.hidden = T.h(
            "button",
            {
                class: "btn-icon cf-tool cf-sm-hide",
                type: "button",
                "data-tip": t("filesShowHidden"),
                "aria-label": t("filesShowHidden"),
                onclick: () => F.toggleHidden(),
            },
            [T.icon("eye-off")],
        );
        el.refresh = T.h(
            "button",
            {
                class: "btn-icon cf-tool",
                type: "button",
                "data-tip": t("filesRefresh"),
                "aria-label": t("filesRefresh"),
                onclick: () => void F.reload(),
            },
            [T.icon("refresh")],
        );
        el.browseActions = T.h("div", { class: "cf-actions" }, [el.newFolder, el.upload, el.sort, el.hidden, el.refresh]);

        el.restore = T.h(
            "button",
            {
                class: "btn-icon cf-tool",
                type: "button",
                "data-tip": t("filesRestore"),
                "aria-label": t("filesRestore"),
                disabled: F.readOnly,
                onclick: () => void F.restoreSelection(),
            },
            [T.icon("restore")],
        );
        el.purge = T.h(
            "button",
            {
                class: "btn-icon cf-tool danger",
                type: "button",
                "data-tip": t("filesDeleteForever"),
                "aria-label": t("filesDeleteForever"),
                disabled: F.readOnly,
                onclick: () => void F.purgeSelection(),
            },
            [T.icon("trash")],
        );
        el.emptyTrash = T.h(
            "button",
            {
                class: "btn-icon cf-tool danger",
                type: "button",
                "data-tip": t("filesEmptyTrash"),
                "aria-label": t("filesEmptyTrash"),
                disabled: F.readOnly,
                onclick: () => void F.emptyTrash(),
            },
            [T.icon("trash")],
        );
        el.trashActions = T.h("div", { class: "cf-actions hidden" }, [el.restore, el.purge, el.emptyTrash, el.refresh]);

        el.more = T.h(
            "button",
            {
                class: "btn-icon cf-tool cf-more",
                type: "button",
                "data-tip": t("filesActions"),
                "aria-label": t("filesActions"),
                "aria-haspopup": "menu",
                onclick: () => F.openActionsMenu(el.more),
            },
            [T.icon("menu")],
        );

        el.fileInput = T.h("input", {
            type: "file",
            multiple: true,
            hidden: true,
            disabled: F.readOnly,
            onchange(e) {
                const files = [...(e.target.files || [])];
                e.target.value = "";
                if (files.length) void F.uploadFiles(files, F.state.dir);
            },
        });

        el.bar = T.h("div", { class: "cf-bar" }, [
            el.sideToggle,
            el.back,
            el.forward,
            el.up,
            el.crumbs,
            el.search,
            el.browseActions,
            el.trashActions,
            el.more,
            el.fileInput,
        ]);

        el.colName = T.h("button", { class: "cf-col", type: "button", dataset: { sort: "name" }, onclick: () => F.setSort("name") }, [
            T.h("span", { text: t("filesSortName") }),
        ]);
        el.colDate = T.h("button", { class: "cf-col", type: "button", dataset: { sort: "mtime" }, onclick: () => F.setSort("mtime") }, [
            T.h("span", { text: t("filesSortDate") }),
        ]);
        el.colSize = T.h("button", { class: "cf-col", type: "button", dataset: { sort: "size" }, onclick: () => F.setSort("size") }, [
            T.h("span", { text: t("filesSortSize") }),
        ]);
        el.colHead = T.h("div", { class: "cf-colhead" }, [T.h("span", { class: "cf-col-gap" }), el.colName, el.colDate, el.colSize]);
        el.list = T.h("div", { class: "cf-list", role: "listbox", tabindex: "0", "aria-label": t("computerFiles") });
        el.empty = T.h("div", { class: "cf-empty hidden" });
        el.listwrap = T.h("div", { class: "cf-listwrap" }, [el.colHead, el.list, el.empty]);

        el.preview = T.h("aside", { class: "cf-preview", "aria-label": t("filesPreview") });

        el.body = T.h("div", { class: "cf-body" }, [el.listwrap, el.preview]);

        el.foot = T.h("div", { class: "cf-foot" });

        el.main = T.h("div", { class: "cf-main" }, [el.bar, el.body, el.foot]);

        el.drop = T.h("div", { class: "cf-drop hidden" }, [T.icon("upload"), T.h("span", { text: t("filesDropHere") })]);

        wrap.append(el.side, el.sideScrim, el.main, el.drop);
        return wrap;
    };

    F.render = () => {
        F.renderSidebar();
        F.renderToolbar();
        F.renderCrumbs();
        F.renderList();
        F.renderPreview();
        F.renderFoot();
    };

    function sideRow(label, path, opts = {}) {
        const active = opts.active;
        return T.h(
            "button",
            {
                type: "button",
                class: `cf-side-row${active ? " active" : ""}${opts.missing ? " missing" : ""}`,
                dataset: { path: path || "" },
                onclick() {
                    if (opts.onClick) opts.onClick();
                    else if (path) void F.openPath(path);
                },
                ondragover(e) {
                    if (!F.canDropHere() || !path) return;
                    e.preventDefault();
                    e.currentTarget.classList.add("drop");
                },
                ondragleave(e) {
                    e.currentTarget.classList.remove("drop");
                },
                ondrop(e) {
                    e.currentTarget.classList.remove("drop");
                    if (!F.canDropHere() || !path) return;
                    e.preventDefault();
                    void F.dropOn(path);
                },
            },
            [
                T.icon(opts.icon || "folder", "icon-sm"),
                T.h("span", { class: "cf-side-label", text: label }),
                opts.badge ? T.h("span", { class: "cf-side-badge", text: opts.badge }) : null,
            ],
        );
    }

    F.renderSidebar = () => {
        const el = F.els;
        if (!el.sidePlaces) return;
        const roots = F.state.roots;
        const places = roots?.places || [{ id: "home", path: roots?.home || "" }];
        const current = F.state.mode === "browse" ? F.state.dir : "";
        let activeId = "";
        if (current) {
            let best = -1;
            for (const place of places) {
                if (!place.path) continue;
                const root = place.path.replace(/\/+$/, "");
                if (current !== root && !current.startsWith(`${root}/`)) continue;
                if (root.length > best) {
                    best = root.length;
                    activeId = place.id;
                }
            }
        }
        const isActive = (place) => place.id === activeId;

        const rows = [];
        for (const place of places) {
            rows.push(
                sideRow(t(PLACE_LABELS[place.id] || place.id), place.path, {
                    icon: PLACE_ICONS[place.id] || "disk",
                    active: isActive(place),
                    missing: place.exists === false,
                }),
            );
        }

        const trashCount = F.state.trash?.count || 0;
        rows.push(
            T.h("div", { class: "cf-side-sep" }),
            sideRow(t("filesTrash"), null, {
                icon: "trash",
                active: F.state.mode === "trash",
                badge: trashCount ? String(trashCount) : "",
                onClick: () => void F.openTrash(),
            }),
        );
        el.sidePlaces.replaceChildren(...rows);
    };

    F.renderToolbar = () => {
        const el = F.els;
        const s = F.state;
        const trash = s.mode === "trash";
        el.back.disabled = !F.canBack();
        el.forward.disabled = !F.canForward();
        el.up.disabled = trash || !s.parent;
        el.browseActions.classList.toggle("hidden", trash);
        el.trashActions.classList.toggle("hidden", !trash);
        el.newFolder.disabled = F.readOnly;
        el.upload.disabled = F.readOnly;
        el.fileInput.disabled = F.readOnly;
        el.emptyTrash.disabled = F.readOnly || !(s.trash?.count > 0);
        el.restore.disabled = F.readOnly || !s.selection.size;
        el.purge.disabled = F.readOnly || !s.selection.size;
        el.hidden.classList.toggle("on", F.prefs.hidden);
        const hiddenName = F.prefs.hidden ? t("filesHideHidden") : t("filesShowHidden");
        el.hidden.setAttribute("data-tip", hiddenName);
        el.hidden.setAttribute("aria-label", hiddenName);
        el.colHead.classList.toggle("hidden", trash);
        el.search.classList.toggle("hidden", trash);
        F.renderSortMarks();
    };

    F.renderSortMarks = () => {
        const el = F.els;
        for (const btn of [el.colName, el.colDate, el.colSize]) {
            const key = btn.dataset.sort;
            const on = F.prefs.sort === key && !F.state.trash;
            btn.classList.toggle("on", on);
            btn.dataset.order = on ? F.prefs.order : "";
        }
        el.sort.classList.toggle("on", F.prefs.sort !== "name" || F.prefs.order === "desc");
    };

    F.setSort = (key) => {
        if (F.prefs.sort === key) F.prefs.order = F.prefs.order === "asc" ? "desc" : "asc";
        else {
            F.prefs.sort = key;
            F.prefs.order = "asc";
        }
        F.savePrefs();
        void F.reload();
    };

    F.toggleHidden = () => {
        F.prefs.hidden = !F.prefs.hidden;
        F.savePrefs();
        void F.reload();
    };

    F.openActionsMenu = (anchor) => {
        const s = F.state;
        const items = [];
        if (s.mode === "trash") {
            if (F.readOnly) {
                items.push({ label: t("filesRefresh"), icon: "refresh", onSelect: () => void F.reload() });
            } else {
                items.push({ label: t("filesRestore"), icon: "restore", onSelect: () => void F.restoreSelection() });
                items.push({ label: t("filesDeleteForever"), icon: "trash", danger: true, onSelect: () => void F.purgeSelection() });
                items.push({ sep: true }, { label: t("filesEmptyTrash"), icon: "trash", danger: true, onSelect: () => void F.emptyTrash() });
            }
            T.ctxmenu.open({ anchor, items });
            return;
        }
        if (!F.readOnly) {
            items.push({ label: t("filesNewFolder"), icon: "folder-plus", onSelect: () => void F.newFolder() });
            items.push({ label: t("filesUpload"), icon: "upload", onSelect: () => F.els.fileInput.click() });
            if (s.clipboard?.paths?.length) items.push({ label: t("filesPaste"), onSelect: () => void F.paste(s.dir) });
            items.push({ sep: true });
        }
        items.push({ label: t("filesRefresh"), icon: "refresh", onSelect: () => void F.reload() });
        items.push({
            label: t("filesShowHidden") + (F.prefs.hidden ? " ✓" : ""),
            onSelect: () => F.toggleHidden(),
        });
        items.push({
            label: t("filesSort"),
            children: ["name", "mtime", "size"].map((key) => ({
                label: t(`filesSort${key === "name" ? "Name" : key === "mtime" ? "Date" : "Size"}`),
                checked: F.prefs.sort === key,
                onSelect: () => F.setSort(key),
            })),
        });
        T.ctxmenu.open({ anchor, items });
    };

    F.openSortMenu = (anchor) => {
        const item = (labelKey, key) => ({
            label: t(labelKey),
            checked: F.prefs.sort === key,
            onSelect: () => {
                if (F.prefs.sort === key) F.prefs.order = F.prefs.order === "asc" ? "desc" : "asc";
                else {
                    F.prefs.sort = key;
                    F.prefs.order = "asc";
                }
                F.savePrefs();
                void F.reload();
            },
        });
        T.ctxmenu.open({
            anchor,
            items: [
                item("filesSortName", "name"),
                item("filesSortDate", "mtime"),
                item("filesSortSize", "size"),
                { sep: true },
                {
                    label: t("filesSortAsc"),
                    checked: F.prefs.order === "asc",
                    onSelect: () => {
                        F.prefs.order = "asc";
                        F.savePrefs();
                        void F.reload();
                    },
                },
                {
                    label: t("filesSortDesc"),
                    checked: F.prefs.order === "desc",
                    onSelect: () => {
                        F.prefs.order = "desc";
                        F.savePrefs();
                        void F.reload();
                    },
                },
            ],
        });
    };

    F.renderCrumbs = () => {
        const el = F.els;
        const s = F.state;
        el.crumbs.replaceChildren();
        if (s.mode === "trash") {
            el.crumbs.append(T.h("span", { class: "cf-crumb current", text: t("filesTrash") }));
            return;
        }
        const path = s.dir || "";
        const parts = path.split("/").filter(Boolean);
        const base = T.h("button", { class: "cf-crumb", type: "button", text: "/", onclick: () => void F.openPath("/") });
        el.crumbs.append(base);
        let acc = "";
        parts.forEach((part, i) => {
            acc += `/${part}`;
            const target = acc;
            const isLast = i === parts.length - 1;
            el.crumbs.append(
                T.icon("chevron", "cf-crumb-sep"),
                T.h("button", {
                    class: `cf-crumb${isLast ? " current" : ""}`,
                    type: "button",
                    text: part,
                    title: target,
                    onclick: () => void F.openPath(target),
                    ondragover(e) {
                        if (!F.canDropHere()) return;
                        e.preventDefault();
                        e.currentTarget.classList.add("drop");
                    },
                    ondragleave(e) {
                        e.currentTarget.classList.remove("drop");
                    },
                    ondrop(e) {
                        e.currentTarget.classList.remove("drop");
                        if (!F.canDropHere()) return;
                        e.preventDefault();
                        void F.dropOn(target);
                    },
                }),
            );
        });
        el.crumbs.scrollLeft = el.crumbs.scrollWidth;
    };

    const ICON_RULES = [
        [/\.(png|jpe?g|gif|webp|avif|svg)$/i, "image"],
        [/\.(js|mjs|cjs|ts|tsx|jsx|json|css|html|py|sh|yml|yaml|xml|toml)$/i, "code"],
        [/\.(md|txt|csv|log)$/i, "file"],
        [/\.(mp4|webm|mov|mp3|wav|ogg|m4a)$/i, "play"],
    ];
    function iconFor(entry) {
        if (entry.kind === "dir") return "folder";
        for (const [re, icon] of ICON_RULES) if (re.test(entry.name)) return icon;
        return "file";
    }

    function renameInput(entry) {
        return T.h("input", {
            class: "cf-rename",
            type: "text",
            value: entry.name,
            spellcheck: "false",
            autocomplete: "off",
            "aria-label": t("filesRename"),
            onkeydown(e) {
                e.stopPropagation();
                if (e.key === "Enter") {
                    e.preventDefault();
                    void F.commitRename(entry, e.target.value);
                } else if (e.key === "Escape") {
                    e.preventDefault();
                    F.cancelRename();
                }
            },
            onblur(e) {
                if (F.state.renaming !== entry.path) return;
                void F.commitRename(entry, e.target.value, { blur: true });
            },
        });
    }

    function rowFor(entry, index) {
        const s = F.state;
        const selected = s.selection.has(entry.path);
        const renaming = s.renaming === entry.path;
        const row = T.h("div", {
            class: `cf-row${selected ? " sel" : ""}${entry.kind === "dir" ? " dir" : ""}${renaming ? " renaming" : ""}`,
            role: "option",
            "aria-selected": selected ? "true" : "false",
            "aria-label": entry.name,
            dataset: { path: entry.path, index: String(index) },
            draggable: renaming || F.readOnly ? null : "true",
            ondragstart(e) {
                F.startDrag(e, entry);
            },
            ondragend() {
                F.dragPaths = null;
                F.clearDropMarks();
            },
            ondragover(e) {
                if (entry.kind !== "dir" || !F.canDropHere()) return;
                e.preventDefault();
                row.classList.add("drop");
            },
            ondragleave() {
                row.classList.remove("drop");
            },
            ondrop(e) {
                row.classList.remove("drop");
                if (entry.kind !== "dir" || !F.canDropHere()) return;
                e.preventDefault();
                e.stopPropagation();
                void F.dropOn(entry.path);
            },
        });
        row.append(
            T.icon(iconFor(entry), "cf-ico"),
            renaming ? renameInput(entry) : T.h("span", { class: "cf-name", text: entry.name }),
            T.h("span", { class: "cf-date", text: F.formatDate(entry.mtime) }),
            T.h("span", { class: "cf-size", text: entry.kind === "file" ? T.util.formatSize(entry.size) : "" }),
        );
        if (!renaming) T.ctxmenu?.attach(row, () => F.rowMenu(entry));
        return row;
    }

    function trashRowFor(item, selected) {
        const row = T.h("div", {
            class: `cf-row trash${selected ? " sel" : ""}`,
            role: "option",
            "aria-selected": selected ? "true" : "false",
            "aria-label": item.name,
            dataset: { path: item.id },
        });
        row.append(
            T.icon(item.kind === "dir" ? "folder" : "file", "cf-ico"),
            T.h("span", { class: "cf-name", text: item.name }),
            T.h("span", { class: "cf-date", text: F.formatDate(item.deletedAt) }),
            T.h("span", { class: "cf-size", text: item.kind === "dir" ? "" : T.util.formatSize(item.size || 0) }),
        );
        T.ctxmenu?.attach(row, () => F.trashMenu(item));
        return row;
    }

    F.renderList = () => {
        const el = F.els;
        const s = F.state;
        if (!el.list) return;
        const scrollTop = el.list.scrollTop;
        el.list.replaceChildren();
        el.empty.classList.add("hidden");
        el.empty.replaceChildren();

        if (s.error) {
            el.empty.classList.remove("hidden");
            el.empty.append(T.h("div", { class: "cf-empty-text", text: s.error }));
            return;
        }

        if (s.mode === "trash") {
            const items = s.trash?.items || [];
            if (!items.length) {
                el.empty.classList.remove("hidden");
                el.empty.append(T.h("div", { class: "cf-empty-text", text: t("filesTrashEmpty") }));
                return;
            }
            const rows = items.map((item) => trashRowFor(item, s.selection.has(item.id)));
            el.list.append(...rows);
            el.list.scrollTop = scrollTop;
            return;
        }

        const visible = F.visibleEntries();
        if (!visible.length) {
            el.empty.classList.remove("hidden");
            el.empty.append(T.h("div", { class: "cf-empty-text", text: s.filter ? t("filesNoMatch") : t("filesEmpty") }));
            return;
        }
        const rows = visible.map((entry, index) => rowFor(entry, index));
        el.list.append(...rows);
        el.list.scrollTop = scrollTop;
        const input = el.list.querySelector(".cf-rename");
        if (input) {
            input.focus({ preventScroll: true });
            const dot = input.value.lastIndexOf(".");
            input.setSelectionRange(0, dot > 0 ? dot : input.value.length);
        }
    };

    F.syncRowSelection = () => {
        const s = F.state;
        const key = s.mode === "trash" ? "id" : "path";
        for (const row of F.els.list?.children || []) {
            const id = row.dataset?.[key];
            if (!id) continue;
            const on = s.selection.has(id);
            row.classList.toggle("sel", on);
            row.setAttribute("aria-selected", on ? "true" : "false");
        }
    };

    let statusTimer = 0;
    F.renderFoot = () => {
        const el = F.els;
        if (!el.foot) return;
        const s = F.state;
        if (s.status) {
            el.foot.textContent = s.status;
            clearTimeout(statusTimer);
            statusTimer = setTimeout(() => {
                s.status = "";
                F.renderFoot();
            }, 3000);
            return;
        }
        if (s.mode === "trash") {
            el.foot.textContent = "";
            return;
        }
        if (s.selection.size) {
            el.foot.textContent = t("filesSelectedCount", { n: s.selection.size, total: s.entries.length });
            return;
        }
        el.foot.textContent = s.truncated ? t("filesTruncated", { n: s.entries.length }) : "";
    };
})(window.Taby);
