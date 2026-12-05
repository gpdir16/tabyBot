window.Taby = window.Taby ?? {};

((T) => {
    "use strict";

    const ATTACHED_FILES_MARK = "[User attached files]";

    function displayUserText(content) {
        const s = String(content || "");
        const i = s.indexOf(ATTACHED_FILES_MARK);
        return i === -1 ? s : s.slice(0, i).trim();
    }

    const SIZE_UNITS = ["B", "KB", "MB", "GB", "TB"];

    function formatSize(bytes) {
        const size = Number(bytes);
        if (!Number.isFinite(size) || size < 0) return "";
        let value = size;
        let unit = 0;
        while (value >= 1024 && unit < SIZE_UNITS.length - 1) {
            value /= 1024;
            unit += 1;
        }
        if (unit === 0) return `${Math.round(value)} B`;
        return `${value >= 100 ? Math.round(value) : value.toFixed(1)} ${SIZE_UNITS[unit]}`;
    }

    function fileType(mime, name) {
        const ext = String(name || "")
            .split(".")
            .pop();
        if (ext && ext !== name && ext.length <= 8) return ext.toUpperCase();
        const sub = String(mime || "")
            .split("/")
            .pop();
        if (sub && sub !== "octet-stream") return sub.toUpperCase();
        return "FILE";
    }

    function safeColor(value) {
        return /^#[0-9a-f]{6}$/i.test(String(value || "")) ? String(value) : "var(--accent)";
    }

    function pushUrl(url, state = null) {
        try {
            history.pushState(state, "", T.windows ? T.windows.urlWith(url) : url);
            T.windows?.noteUrl?.();
            T.spaces?.noteUrl?.();
            return true;
        } catch {
            return false;
        }
    }

    function replaceUrl(url, state = null) {
        try {
            history.replaceState(state, "", T.windows ? T.windows.urlWith(url) : url);
            T.windows?.noteUrl?.();
            T.spaces?.noteUrl?.();
            return true;
        } catch {
            return false;
        }
    }

    T.util = { displayUserText, formatSize, fileType, safeColor, pushUrl, replaceUrl };
})(window.Taby);
