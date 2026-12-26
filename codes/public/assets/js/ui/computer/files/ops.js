((T) => {
    "use strict";
    T.compFiles ??= {};
    const F = T.compFiles;
    const t = (k, v) => T.i18n.t(k, v);

    F.dragPaths = null;

    F.rowMenu = (entry) => {
        const s = F.state;
        const paths = s.selection.has(entry.path) ? F.selectedPaths() : [entry.path];
        const many = paths.length > 1;
        const items = [];
        if (entry.kind === "dir") {
            items.push({ label: t("filesOpen"), icon: "folder", onSelect: () => void F.openPath(entry.path) });
        } else {
            items.push({ label: t("filesDownload"), icon: "download", onSelect: () => F.download(entry.path) });
            if (!F.readOnly && F.isTextEditableFile(entry)) items.push({ label: t("filesEdit"), icon: "pencil", onSelect: () => F.startEdit(entry) });
        }
        if (F.readOnly) {
            items.push({ sep: true }, { label: t("filesCopyPath"), onSelect: () => F.copyPath(entry.path) });
            return items;
        }
        items.push({ sep: true });
        if (!many) items.push({ label: t("filesRename"), icon: "pencil", onSelect: () => F.startRename(entry) });
        items.push({ label: t("filesDuplicate"), icon: "copy", onSelect: () => void F.transfer(paths, s.dir, "copy") });
        items.push({ label: t("filesCopy"), icon: "copy", onSelect: () => F.copySelection("copy") });
        items.push({ label: t("filesCut"), onSelect: () => F.copySelection("cut") });
        if (entry.kind === "dir" && s.clipboard?.paths?.length) {
            items.push({ label: t("filesPaste"), onSelect: () => void F.paste(entry.path) });
        }
        items.push({ sep: true }, { label: t("filesCopyPath"), onSelect: () => F.copyPath(entry.path) });
        items.push({ sep: true }, { label: t("filesMoveToTrash"), icon: "trash", danger: true, onSelect: () => void F.trashSelection() });
        return items;
    };

    F.areaMenu = () => {
        const s = F.state;
        const items = [];
        if (F.readOnly) {
            if (s.mode !== "trash") items.push({ label: t("filesCopyPath"), onSelect: () => F.copyPath(s.dir) });
            items.push({ label: t("filesRefresh"), onSelect: () => void F.reload() });
            return items;
        }
        if (s.mode === "trash") {
            items.push({ label: t("filesRestore"), icon: "restore", onSelect: () => void F.restoreSelection() });
            items.push({ label: t("filesDeleteForever"), icon: "trash", danger: true, onSelect: () => void F.purgeSelection() });
            items.push({ sep: true }, { label: t("filesEmptyTrash"), icon: "trash", danger: true, onSelect: () => void F.emptyTrash() });
            return items;
        }
        items.push({ label: t("filesNewFolder"), icon: "folder-plus", onSelect: () => void F.newFolder() });
        items.push({ label: t("filesUpload"), icon: "upload", onSelect: () => F.els.fileInput.click() });
        if (s.clipboard?.paths?.length) items.push({ label: t("filesPaste"), onSelect: () => void F.paste(s.dir) });
        items.push({ sep: true }, { label: t("filesCopyPath"), onSelect: () => F.copyPath(s.dir) });
        items.push({ label: t("filesRefresh"), onSelect: () => void F.reload() });
        return items;
    };

    F.trashMenu = (item) => {
        const s = F.state;
        const ids = s.selection.has(item.id) ? [...s.selection] : [item.id];
        if (F.readOnly) return [{ label: t("filesCopyPath"), onSelect: () => F.copyPath(item.originalPath) }];
        return [
            { label: t("filesRestore"), icon: "restore", onSelect: () => void F.restoreSelection() },
            { label: t("filesCopyPath"), onSelect: () => F.copyPath(item.originalPath) },
            { sep: true },
            { label: t("filesDeleteForever"), icon: "trash", danger: true, onSelect: () => void F.purgeSelection(ids) },
        ];
    };

    F.isTextEditableFile = (entry) => {
        if (entry?.kind !== "file") return false;
        if (F.isImage(entry.name) || F.isPdf(entry.name) || F.isMedia(entry.name)) return false;
        return !/\.(zip|gz|tar|7z|rar|exe|dll|so|dylib|woff2?|ttf|otf|ico|class|jar|wasm|bin|dat|db|sqlite)$/i.test(entry.name || "");
    };

    F.startRename = (entry) => {
        if (F.readOnly || !entry?.path || F.state.mode !== "browse") return;
        F.state.renaming = entry.path;
        F.renderList();
    };

    F.cancelRename = () => {
        F.state.renaming = null;
        F.renderList();
    };

    F.commitRename = async (entry, rawName) => {
        const s = F.state;
        if (F.readOnly || s.renaming !== entry.path) return;
        const name = String(rawName || "").trim();
        if (!name || name === entry.name) {
            F.cancelRename();
            return;
        }
        s.renaming = null;
        F.renderList();
        try {
            const r = await T.api.containerRename(entry.path, name);
            const oldPath = entry.path;
            entry.path = r?.path || F.joinPath(F.dirName(oldPath), name);
            entry.name = r?.name || name;
            if (s.selection.delete(oldPath)) s.selection.add(entry.path);
            if (s.preview === entry) s.preview = entry;
            F.renderList();
            F.syncRowSelection();
            F.renderPreview();
            F.renderFoot();
        } catch (err) {
            F.setStatus(F.errorText(err, t("filesRenameFailed")));
            s.renaming = entry.path;
            F.renderList();
        }
    };

    function uniqueLocal(names, base) {
        const taken = new Set(names);
        if (!taken.has(base)) return base;
        for (let i = 2; i < 1000; i += 1) {
            const candidate = `${base} ${i}`;
            if (!taken.has(candidate)) return candidate;
        }
        return `${base} ${Date.now()}`;
    }

    F.newFolder = async () => {
        const s = F.state;
        if (F.readOnly || s.mode !== "browse" || !s.dir) return;
        try {
            const name = uniqueLocal(
                s.entries.map((e) => e.name),
                t("filesUntitledFolder"),
            );
            const r = await T.api.containerMkdir(s.dir, name);
            await F.openPath(s.dir);
            const entry = F.state.entries.find((e) => e.path === r?.path);
            if (entry) {
                F.select(entry, F.state.entries.indexOf(entry));
                F.startRename(entry);
            }
        } catch (err) {
            F.setStatus(F.errorText(err, t("filesNewFolderFailed")));
        }
    };

    F.copySelection = (mode) => {
        if ((F.readOnly && mode === "cut") || F.state.mode !== "browse") return;
        const paths = F.selectedPaths();
        if (!paths.length) return;
        F.state.clipboard = { mode, paths };
        F.renderToolbar();
        F.setStatus(mode === "cut" ? t("filesCutDone", { n: paths.length }) : t("filesCopyDone", { n: paths.length }));
    };

    F.transfer = async (paths, dest, mode) => {
        if (F.readOnly || !paths?.length || !dest) return;
        try {
            const r = await T.api.containerTransfer(paths, dest, mode);
            const failed = r?.errors?.length || 0;
            if (failed) F.setStatus(t("filesTransferPartial", { n: failed }));
            else F.setStatus(mode === "cut" ? t("filesMoveDone", { n: paths.length }) : t("filesCopyDone", { n: paths.length }));
            if (mode === "cut" && !failed) F.state.clipboard = null;
            F.syncTrash(r?.trash);
            await F.openPath(F.state.dir || dest);
        } catch (err) {
            F.setStatus(F.errorText(err, t("filesActionFailed")));
        }
    };

    F.paste = async (dest) => {
        if (F.readOnly) return;
        const clip = F.state.clipboard;
        if (!clip?.paths?.length || !dest) return;
        await F.transfer(clip.paths, dest, clip.mode);
    };

    F.trashSelection = async () => {
        if (F.readOnly) return;
        const paths = F.selectedPaths();
        if (!paths.length) return;
        const title = paths.length === 1 ? t("filesTrashTitleOne", { name: F.baseName(paths[0]) }) : t("filesTrashTitle", { n: paths.length });
        if (!(await T.confirm({ title, text: t("filesTrashText"), confirmLabel: t("filesMoveToTrash"), danger: true }))) return;
        try {
            const r = await T.api.containerTrash(paths);
            F.syncTrash(r?.trash);
            const failed = r?.errors?.length || 0;
            F.setStatus(failed ? t("filesTrashPartial", { n: failed }) : t("filesTrashed", { n: paths.length }));
            F.clearSelection();
            await F.openPath(F.state.dir);
        } catch (err) {
            F.setStatus(F.errorText(err, t("filesActionFailed")));
        }
    };

    F.restoreSelection = async () => {
        if (F.readOnly) return;
        const ids = [...F.state.selection];
        if (!ids.length) return;
        F.setBusy(true);
        try {
            const r = await T.api.containerRestore(ids);
            const failed = r?.errors?.length || 0;
            F.setStatus(failed ? t("filesRestorePartial", { n: failed }) : t("filesRestored", { n: r?.restored?.length || ids.length }));
            F.syncTrash(r);
            F.clearSelection();
            await F.openTrash();
        } catch (err) {
            F.setStatus(F.errorText(err, t("filesActionFailed")));
        } finally {
            F.setBusy(false);
        }
    };

    F.purgeSelection = async (explicitIds) => {
        if (F.readOnly) return;
        const ids = explicitIds || [...F.state.selection];
        if (!ids.length) return;
        const title =
            ids.length === 1
                ? t("filesPurgeTitleOne", { name: F.state.trash?.items?.find((it) => it.id === ids[0])?.name || "" })
                : t("filesPurgeTitle", { n: ids.length });
        if (!(await T.confirm({ title, text: t("filesPurgeText"), confirmLabel: t("filesDeleteForever"), danger: true }))) return;
        F.setBusy(true);
        try {
            const r = await T.api.containerPurge(ids);
            F.syncTrash(r);
            F.setStatus(t("filesPurged"));
            F.clearSelection();
            await F.openTrash();
        } catch (err) {
            F.setStatus(F.errorText(err, t("filesActionFailed")));
        } finally {
            F.setBusy(false);
        }
    };

    F.emptyTrash = async () => {
        if (F.readOnly || !(F.state.trash?.count > 0)) return;
        if (
            !(await T.confirm({ title: t("filesEmptyTrashTitle"), text: t("filesEmptyTrashText"), confirmLabel: t("filesEmptyTrash"), danger: true }))
        )
            return;
        F.setBusy(true);
        try {
            const r = await T.api.containerPurge([], true);
            F.syncTrash(r);
            F.setStatus(t("filesPurged"));
            F.clearSelection();
            await F.openTrash();
        } catch (err) {
            F.setStatus(F.errorText(err, t("filesActionFailed")));
        } finally {
            F.setBusy(false);
        }
    };

    F.uploadFiles = async (files, dest) => {
        if (F.readOnly || !files?.length || !dest || F.state.mode !== "browse") return;
        F.setBusy(true);
        let failed = 0;
        try {
            for (let i = 0; i < files.length; i += 1) {
                const file = files[i];
                F.setStatus(t("filesUploading", { name: file.name, i: i + 1, n: files.length }));
                try {
                    await T.api.containerUpload(dest, file);
                } catch {
                    failed += 1;
                }
            }
            F.setStatus(failed ? t("filesUploadFailed", { n: failed }) : t("filesUploaded", { n: files.length }));
            await F.openPath(dest);
        } finally {
            F.setBusy(false);
        }
    };

    F.download = async (path) => {
        const url = await T.api.mediaUrl(T.api.containerFileHref(path));
        if (!url) return;
        const a = T.h("a", { href: url, download: "" });
        document.body.append(a);
        a.click();
        a.remove();
    };

    F.copyPath = (path) => {
        if (!path) return;
        void T.copyText(String(path)).then((ok) => F.setStatus(ok ? t("filesPathCopied") : String(path)));
    };

    F.canDropHere = () => !F.readOnly && Boolean(F.state.clipboard?.paths?.length || F.dragPaths?.length);

    F.startDrag = (e, entry) => {
        if (F.readOnly) return;
        const s = F.state;
        const paths = s.selection.has(entry.path) ? F.selectedPaths() : [entry.path];
        F.dragPaths = paths;
        try {
            e.dataTransfer.setData("text/plain", paths.join("\n"));
            e.dataTransfer.setData("application/x-taby-files", JSON.stringify(paths));
            e.dataTransfer.effectAllowed = "copyMove";
        } catch {
            // 일부 브라우저는 dataTransfer 쓰기를 막는다. dragPaths로 계속 진행한다
        }
    };

    F.dropOn = async (dest) => {
        if (F.readOnly) return;
        const paths = F.dragPaths;
        F.dragPaths = null;
        F.clearDropMarks();
        if (paths?.length) {
            await F.transfer(paths, dest, "cut");
            return;
        }
        if (F.state.clipboard?.paths?.length) await F.paste(dest);
    };

    F.clearDropMarks = () => {
        for (const el of F.els?.wrap?.querySelectorAll(".drop") || []) el.classList.remove("drop");
        F.els?.drop?.classList.add("hidden");
    };

    F.bindExternalDrop = (wrap) => {
        const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes("Files");
        let depth = 0;
        wrap.addEventListener("dragenter", (e) => {
            if (F.readOnly || !hasFiles(e) || F.state.mode !== "browse") return;
            e.preventDefault();
            depth += 1;
            F.els.drop.classList.remove("hidden");
        });
        wrap.addEventListener("dragover", (e) => {
            if (F.readOnly || !hasFiles(e) || F.state.mode !== "browse") return;
            e.preventDefault();
            e.dataTransfer.dropEffect = "copy";
        });
        wrap.addEventListener("dragleave", (e) => {
            if (!hasFiles(e)) return;
            depth = Math.max(0, depth - 1);
            if (!depth) F.els.drop.classList.add("hidden");
        });
        wrap.addEventListener("drop", (e) => {
            if (F.readOnly || !hasFiles(e) || F.state.mode !== "browse") return;
            e.preventDefault();
            depth = 0;
            F.els.drop.classList.add("hidden");
            const files = [...(e.dataTransfer.files || [])];
            if (files.length) void F.uploadFiles(files, F.state.dir);
        });
    };
})(window.Taby);
