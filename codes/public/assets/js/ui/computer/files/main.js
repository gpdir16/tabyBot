((T) => {
    "use strict";
    T.compFiles ??= {};
    const F = T.compFiles;

    let touchUsed = false;

    function items() {
        return F.currentItems();
    }
    function idOf(item) {
        return F.itemsId(item);
    }

    F.create = () => {
        const pane = F.build();
        bind(pane);
        return pane;
    };

    function bind(pane) {
        const el = F.els;
        el.list.addEventListener("pointerdown", (e) => {
            touchUsed = e.pointerType === "touch";
        });
        el.list.addEventListener("click", onClick);
        el.list.addEventListener("dblclick", onDoubleClick);
        el.list.addEventListener("contextmenu", onContextMenu);
        el.list.addEventListener("keydown", onKeyDown);
        el.list.addEventListener("dragover", (e) => {
            if (!F.canDropHere()) return;
            e.preventDefault();
            el.list.classList.add("drop-area");
        });
        el.list.addEventListener("dragleave", () => el.list.classList.remove("drop-area"));
        el.list.addEventListener("drop", (e) => {
            el.list.classList.remove("drop-area");
            if (!F.canDropHere()) return;
            e.preventDefault();
            if (F.state.mode === "browse" && F.state.dir) void F.dropOn(F.state.dir);
        });
        T.ctxmenu.attach(el.list, () => F.areaMenu());
        F.bindExternalDrop(pane);
    }

    function refreshSelectionUI() {
        F.syncRowSelection();
        F.renderPreview();
        F.renderFoot();
        F.renderToolbar();
    }

    function selectAt(item, index) {
        if (!item) return;
        F.selectOnly(idOf(item), index);
        F.state.editor = null;
        F.state.preview = F.state.mode === "browse" ? item : null;
        refreshSelectionUI();
    }

    function onClick(e) {
        if (e.target.closest?.(".cf-rename")) return;
        const row = e.target.closest?.(".cf-row");
        if (!row) {
            F.els.list.focus({ preventScroll: true });
            if (F.state.selection.size) {
                F.clearSelection();
                F.state.preview = null;
                F.state.editor = null;
                refreshSelectionUI();
            }
            return;
        }
        F.els.list.focus({ preventScroll: true });
        const list = items();
        const id = row.dataset.path;
        const index = list.findIndex((item) => idOf(item) === id);
        const item = list[index];
        if (!item) return;
        if (e.shiftKey) {
            F.selectRange(index);
            F.state.preview = F.state.mode === "browse" ? item : null;
            F.state.editor = null;
            refreshSelectionUI();
        } else if (e.metaKey || e.ctrlKey) {
            F.toggleSelected(id, index);
            F.state.preview = F.state.mode === "browse" ? item : null;
            F.state.editor = null;
            refreshSelectionUI();
        } else {
            selectAt(item, index);
            if (touchUsed && F.state.mode === "browse" && item.kind === "dir") void F.openPath(item.path);
        }
    }

    function onDoubleClick(e) {
        const row = e.target.closest?.(".cf-row");
        if (!row || F.state.mode !== "browse") return;
        const item = items().find((it) => it.path === row.dataset.path);
        if (!item) return;
        if (item.kind === "dir") {
            void F.openPath(item.path);
            return;
        }
        if (F.isImage(item.name) || F.isPdf(item.name) || F.isMedia(item.name)) {
            const href = T.api.containerFileHref(item.path, true);
            if (T.transport?.isActive()) {
                void T.api.mediaUrl(href).then((url) => {
                    if (url) window.open(url, "_blank", "noopener");
                });
            } else window.open(href, "_blank", "noopener");
        }
    }

    function onContextMenu(e) {
        const row = e.target.closest?.(".cf-row");
        if (!row) return;
        const id = row.dataset.path;
        if (F.state.selection.has(id)) return;
        const list = items();
        selectAt(
            list.find((item) => idOf(item) === id),
            list.findIndex((item) => idOf(item) === id),
        );
    }

    function ensureVisible(index) {
        F.els.list.querySelector(`.cf-row[data-index="${index}"]`)?.scrollIntoView({ block: "nearest" });
    }

    function moveSelection(to) {
        const list = items();
        if (!list.length) return;
        const index = Math.max(0, Math.min(list.length - 1, to));
        selectAt(list[index], index);
        ensureVisible(index);
    }

    function handleEscape(e) {
        const s = F.state;
        if (s.editor) {
            e.preventDefault();
            void F.cancelEdit();
            return true;
        }
        if (s.renaming) {
            e.preventDefault();
            F.cancelRename();
            return true;
        }
        if (s.sidebar) {
            e.preventDefault();
            F.closeSidebar();
            return true;
        }
        if (s.selection.size) {
            e.preventDefault();
            F.clearSelection();
            s.preview = null;
            refreshSelectionUI();
            return true;
        }
        return false;
    }

    function handleMeta(e, key, ids) {
        if (key === "a") {
            e.preventDefault();
            F.state.selection = new Set(ids);
            F.state.anchor = 0;
            refreshSelectionUI();
            return true;
        }
        if (key === "c" || key === "x") {
            e.preventDefault();
            F.copySelection(key === "c" ? "copy" : "cut");
            return true;
        }
        if (key === "v") {
            e.preventDefault();
            if (!F.readOnly && F.state.mode === "browse") void F.paste(F.state.dir);
            return true;
        }
        if (e.shiftKey && key === "n") {
            e.preventDefault();
            if (!F.readOnly && F.state.mode === "browse") void F.newFolder();
            return true;
        }
        return false;
    }

    function handleNavKey(e, last) {
        const targets = { ArrowDown: last + 1, ArrowUp: last < 0 ? 0 : last - 1, Home: 0, End: items().length - 1 };
        if (!(e.key in targets)) return false;
        e.preventDefault();
        moveSelection(targets[e.key]);
        return true;
    }

    function onKeyDown(e) {
        const s = F.state;
        const list = items();
        const ids = list.map((item) => idOf(item));
        const selected = [...s.selection];
        const last = selected.length ? ids.indexOf(selected[selected.length - 1]) : -1;
        const meta = e.metaKey || e.ctrlKey;
        const key = e.key.toLowerCase();

        if (handleNavKey(e, last)) return;
        if (e.key === "F2") {
            const item = list[last];
            if (item && s.mode === "browse" && !F.readOnly) {
                e.preventDefault();
                F.startRename(item);
            }
            return;
        }
        if (e.key === "Enter") {
            e.preventDefault();
            const item = list[last];
            if (!item) return;
            if (s.mode === "trash") {
                if (!F.readOnly) void F.restoreSelection();
            } else if (item.kind === "dir") void F.openPath(item.path);
            else if (!F.readOnly && F.isTextEditableFile(item)) F.startEdit(item);
            return;
        }
        if (e.key === "Delete" || e.key === "Backspace") {
            e.preventDefault();
            if (s.mode === "trash") void F.purgeSelection();
            else void F.trashSelection();
            return;
        }
        if (e.key === "Escape") {
            handleEscape(e);
            return;
        }
        if (meta) handleMeta(e, key, ids);
    }

    F.route = (route) => {
        const r = route || {};
        const s = F.state;
        if (!s.loaded) void F.loadRoots();
        if (r.trash) {
            if (s.mode !== "trash") void F.openTrash({ silent: true });
            return;
        }
        if (r.path) {
            if (s.mode === "browse" && s.dir === r.path) return;
            void F.openPath(r.path, { silent: true });
            return;
        }
        if (s.mode === "trash") {
            void F.openPath(s.dir || "", { silent: true });
            return;
        }
        if (!s.loaded) void F.openPath("", { silent: true });
    };

    F.closePreview = async () => {
        if (F.state.editor) {
            await F.cancelEdit();
            if (F.state.editor) return;
        }
        F.clearSelection();
        F.state.preview = null;
        F.syncRowSelection();
        F.renderPreview();
        F.renderFoot();
        F.renderToolbar();
    };

    F.show = (pending) => {
        const s = F.state;
        if (!s.loaded) void F.loadRoots();
        if (pending) {
            void F.openPath(pending);
            return;
        }
        if (!s.loaded) void F.openPath("");
    };
})(window.Taby);
