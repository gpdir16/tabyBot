((T) => {
    "use strict";
    T.compFiles ??= {};
    const F = T.compFiles;
    const t = (k, v) => T.i18n.t(k, v);

    const PREFS_KEY = "tabybot.files.prefs";
    const HISTORY_MAX = 80;

    F.state = {
        mode: "browse",
        dir: null,
        parent: null,
        entries: [],
        truncated: false,
        selection: new Set(),
        anchor: -1,
        history: [],
        hIndex: -1,
        filter: "",
        roots: null,
        trash: null,
        preview: null,
        previewSeq: 0,
        editor: null,
        renaming: null,
        clipboard: null,
        busy: 0,
        status: "",
        error: "",
        sidebar: false,
        loaded: false,
        seq: 0,
    };

    function readPrefs() {
        const fallback = { sort: "name", order: "asc", hidden: false };
        try {
            const raw = JSON.parse(localStorage.getItem(PREFS_KEY) || "null");
            if (!raw || typeof raw !== "object") return fallback;
            return {
                sort: raw.sort === "mtime" || raw.sort === "size" ? raw.sort : "name",
                order: raw.order === "desc" ? "desc" : "asc",
                hidden: Boolean(raw.hidden),
            };
        } catch {
            return fallback;
        }
    }
    F.prefs = { sort: "name", order: "asc", hidden: false };
    F.loadPrefs = () => {
        F.prefs = readPrefs();
    };
    F.savePrefs = () => {
        try {
            localStorage.setItem(PREFS_KEY, JSON.stringify(F.prefs));
        } catch {
            // 저장소를 쓸 수 없는 환경(사생활 보호 모드 등)에서는 이번 세션에만 적용한다
        }
    };

    F.baseName = (p) => {
        const s = String(p || "").replace(/\/+$/, "");
        return s.split("/").filter(Boolean).pop() || "/";
    };
    F.dirName = (p) => {
        const s = String(p || "").replace(/\/+$/, "");
        const i = s.lastIndexOf("/");
        return i <= 0 ? "/" : s.slice(0, i);
    };
    F.joinPath = (dir, name) => `${String(dir || "").replace(/\/+$/, "")}/${name}`;

    F.formatDate = (iso) => {
        const d = new Date(iso);
        if (Number.isNaN(d.getTime())) return "";
        return T.time.format(d, { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
    };

    F.isImage = (name) => /\.(png|jpe?g|gif|webp|avif)$/i.test(String(name || ""));
    F.isPdf = (name) => /\.pdf$/i.test(String(name || ""));
    F.isMedia = (name) => /\.(mp4|webm|mov|mp3|wav|ogg|m4a)$/i.test(String(name || ""));
    F.isAudio = (name) => /\.(mp3|wav|ogg|m4a)$/i.test(String(name || ""));

    F.selectedPaths = () => [...F.state.selection];
    F.clearSelection = () => {
        F.state.selection.clear();
        F.state.anchor = -1;
    };
    F.selectOnly = (path, index) => {
        F.state.selection.clear();
        if (path) F.state.selection.add(path);
        F.state.anchor = Number.isInteger(index) ? index : -1;
    };
    F.toggleSelected = (path, index) => {
        if (F.state.selection.has(path)) F.state.selection.delete(path);
        else F.state.selection.add(path);
        F.state.anchor = Number.isInteger(index) ? index : -1;
    };
    F.selectRange = (index) => {
        const anchor = F.state.anchor >= 0 ? F.state.anchor : index;
        const [from, to] = anchor <= index ? [anchor, index] : [index, anchor];
        F.state.selection.clear();
        for (const item of F.currentItems().slice(from, to + 1)) F.state.selection.add(F.itemsId(item));
    };

    F.currentItems = () => (F.state.mode === "trash" ? F.state.trash?.items || [] : F.visibleEntries());
    F.itemsId = (item) => (F.state.mode === "trash" ? item?.id : item?.path);

    F.visibleEntries = () => {
        const q = F.state.filter.trim().toLowerCase();
        if (!q) return F.state.entries;
        return F.state.entries.filter((e) => e.name.toLowerCase().includes(q));
    };

    F.pushHistory = (path) => {
        if (!path) return;
        const s = F.state;
        if (s.history[s.hIndex] === path) return;
        s.history = s.history.slice(0, s.hIndex + 1);
        s.history.push(path);
        if (s.history.length > HISTORY_MAX) s.history.shift();
        s.hIndex = s.history.length - 1;
    };
    F.canBack = () => F.state.hIndex > 0;
    F.canForward = () => F.state.hIndex >= 0 && F.state.hIndex < F.state.history.length - 1;

    F.setStatus = (text) => {
        F.state.status = String(text || "");
        F.renderFoot();
    };
    F.setBusy = (on) => {
        const s = F.state;
        s.busy = Math.max(0, s.busy + (on ? 1 : -1));
        if (F.els?.wrap) F.els.wrap.classList.toggle("busy", s.busy > 0);
    };

    F.applyListing = (r, selectPath, opt = {}) => {
        const s = F.state;
        s.mode = "browse";
        s.loaded = true;
        s.dir = r?.path || null;
        s.parent = r?.parent || null;
        s.entries = Array.isArray(r?.entries) ? r.entries : [];
        s.truncated = Boolean(r?.truncated);
        s.preview = null;
        s.editor = null;
        s.renaming = null;
        s.filter = "";
        if (F.els?.search) F.els.search.value = "";
        F.clearSelection();
        F.pushHistory(s.dir);
        if (selectPath) {
            const index = s.entries.findIndex((e) => e.path === selectPath);
            if (index >= 0) {
                s.selection.add(selectPath);
                s.anchor = index;
                s.preview = s.entries[index];
            }
        }
        F.closeSidebar();
        F.render();
        T.computerUI?.syncUrl?.(opt.silent ? "replace" : "push");
    };

    F.openPath = async (rawPath, opt = {}) => {
        if (!F.els?.list) return;
        const s = F.state;
        s.error = "";
        const seq = ++s.seq;
        const query = { hidden: F.prefs.hidden, sort: F.prefs.sort, order: F.prefs.order };
        F.setBusy(true);
        try {
            const r = await T.api.containerFiles(rawPath, query);
            if (seq !== s.seq) return;
            if (r?.kind === "file") {
                const listing = await T.api.containerFiles(r.parent, query);
                if (seq !== s.seq) return;
                F.applyListing(listing, r.path, opt);
                return;
            }
            F.applyListing(r, null, opt);
        } catch (err) {
            if (seq !== s.seq) return;
            s.error = T.api.errorText(err, t("computerFilesFailed"));
            F.render();
        } finally {
            F.setBusy(false);
        }
    };

    F.reload = () => (F.state.mode === "trash" ? F.openTrash() : F.openPath(F.state.dir || ""));

    F.openTrash = async (opt = {}) => {
        if (!F.els?.list) return;
        const s = F.state;
        s.error = "";
        const seq = ++s.seq;
        F.setBusy(true);
        try {
            const r = await T.api.containerTrashList();
            if (seq !== s.seq) return;
            s.mode = "trash";
            s.loaded = true;
            s.trash = r;
            s.preview = null;
            s.editor = null;
            s.renaming = null;
            s.filter = "";
            if (F.els.search) F.els.search.value = "";
            F.clearSelection();
            F.closeSidebar();
            F.render();
            T.computerUI?.syncUrl?.(opt.silent ? "replace" : "push");
        } catch (err) {
            if (seq !== s.seq) return;
            s.error = T.api.errorText(err, t("computerFilesFailed"));
            F.render();
        } finally {
            F.setBusy(false);
        }
    };

    F.loadRoots = async () => {
        try {
            const r = await T.api.containerRoots();
            F.state.roots = r;
            F.state.trash = { ...(F.state.trash || {}), count: r?.trash?.count || 0, size: r?.trash?.size || 0 };
            F.renderSidebar();
        } catch {
            // 위치 목록은 없어도 현재 폴더는 쓸 수 있다
        }
    };

    F.syncTrash = (summary) => {
        if (summary && Number.isFinite(summary.count)) F.state.trash = summary;
        F.renderSidebar();
    };

    F.goBack = () => {
        const s = F.state;
        if (!F.canBack()) return;
        s.hIndex -= 1;
        void F.openPath(s.history[s.hIndex]);
    };
    F.goForward = () => {
        const s = F.state;
        if (!F.canForward()) return;
        s.hIndex += 1;
        void F.openPath(s.history[s.hIndex]);
    };
    F.goUp = () => {
        if (F.state.parent) void F.openPath(F.state.parent);
    };

    F.select = (entry, index) => {
        F.selectOnly(entry?.path || null, index);
        F.state.preview = entry || null;
        F.state.editor = null;
        if (F.els?.list) F.syncRowSelection();
        F.renderPreview();
        F.renderFoot();
    };

    F.readText = async (entry) => {
        const seq = ++F.state.previewSeq;
        try {
            const r = await T.api.containerFileText(entry.path);
            if (seq !== F.state.previewSeq) return null;
            return r;
        } catch (err) {
            if (seq !== F.state.previewSeq) return null;
            return { error: T.api.errorText(err, t("computerFilesFailed")) };
        }
    };

    F.errorText = (err, fallback) => {
        const code = String(err?.payload?.error || "");
        if (code === "exists") return t("filesExists");
        if (code === "bad_name" || code === "empty_name") return t("filesBadName");
        if (code === "name_too_long") return t("filesBadName");
        if (code === "protected_path" || code === "trash_path") return t("filesProtected");
        if (code === "permission_denied") return t("filesPermission");
        if (code === "no_space") return t("filesNoSpace");
        if (code === "into_self") return t("filesIntoItself");
        if (code === "upload_too_large") return t("filesTooLarge");
        if (code === "binary_file") return t("computerFilesBinary");
        if (code === "conflict") return t("filesConflictShort");
        if (code === "not_a_directory") return t("filesNotAFolder");
        return T.api.errorText(err, fallback || t("filesActionFailed"));
    };

    F.openSidebar = () => {
        F.state.sidebar = true;
        F.els?.wrap?.classList.add("side-open");
    };
    F.closeSidebar = () => {
        F.state.sidebar = false;
        F.els?.wrap?.classList.remove("side-open");
    };
    F.toggleSidebar = () => (F.state.sidebar ? F.closeSidebar() : F.openSidebar());

    F.readOnly = true;
    F.setReadOnly = (on) => {
        const ro = Boolean(on);
        if (F.readOnly === ro) return;
        F.readOnly = ro;
        if (ro) F.state.renaming = null;
        if (F.els?.list) F.render();
    };
})(window.Taby);
