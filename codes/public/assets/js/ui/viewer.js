((T) => {
    "use strict";

    const t = (k, v) => T.i18n.t(k, v);

    const chat = document.getElementById("main");
    let preview = null;

    const MARKDOWN_EXT = /^(md|markdown)$/i;
    const TEXT_MAX = 2 * 1024 * 1024;
    const TEXT_EXT =
        /^(txt|csv|tsv|json|jsonl|log|diff|patch|yaml|yml|toml|ini|xml|svg|js|mjs|cjs|ts|jsx|tsx|py|rb|go|rs|java|c|h|cc|cpp|hpp|cs|swift|kt|kts|sh|bash|zsh|fish|sql|html|css|scss|less|lua|r|php|pl|conf|cfg|env|properties|gradle|dockerfile|makefile|mk|gitignore|editorconfig)$/i;

    function extOf(name) {
        const m = /\.([A-Za-z0-9]+)$/.exec(String(name || ""));
        return m ? m[1] : "";
    }

    function kindOf(mime, name) {
        const m = String(mime || "").toLowerCase();
        if (m.split(";", 1)[0].trim() === "text/markdown" || MARKDOWN_EXT.test(extOf(name))) return "markdown";
        if (m.startsWith("image/")) return "image";
        if (m.startsWith("video/")) return "video";
        if (m.startsWith("audio/")) return "audio";
        if (m === "application/pdf") return "pdf";
        if (m.startsWith("text/") || m === "application/json" || m === "application/xml" || TEXT_EXT.test(extOf(name))) return "text";
        return "other";
    }

    function inlineUrl(url) {
        if (!/^\/api\/files\//.test(url)) return url;
        return `${url + (url.includes("?") ? "&" : "?")}inline=1`;
    }

    function close() {
        if (!preview) return;
        const { panel, request, covered, opener } = preview;
        const restoreFocus = panel.contains(document.activeElement);
        preview = null;
        request?.abort();
        panel.remove();
        for (const el of covered) el.inert = false;
        document.body.classList.remove("viewer-open");
        if (restoreFocus && opener?.isConnected) opener.focus({ preventScroll: true });
    }

    function fallbackPane(name, isDocument) {
        return T.h("div", { class: "fv-empty", role: "status" }, [
            T.h("span", { class: "fv-empty-name", text: name }),
            T.h("span", { class: "fv-empty-desc", text: t(isDocument ? "fvDocumentUnavailable" : "fvNoPreview") }),
        ]);
    }

    async function loadText(body, { name, url, isDocument, signal }) {
        body.append(T.h("div", { class: "fv-loading", role: "status", text: t("loading") }));
        try {
            const headers = {};
            const token = T.api.getToken();
            if (token) headers.Authorization = `Bearer ${token}`;
            const res = await fetch(url, { headers, signal });
            if (!res.ok || Number(res.headers.get("content-length")) > TEXT_MAX) throw new Error("preview_unavailable");
            const text = await res.text();
            if (text.length > TEXT_MAX) throw new Error("preview_unavailable");
            if (!signal.aborted) body.replaceChildren(isDocument ? T.md.render(text, { document: true }) : T.h("pre", { class: "fv-text", text }));
        } catch {
            if (!signal.aborted) body.replaceChildren(fallbackPane(name, isDocument));
        }
    }

    async function resolveMediaUrl(url) {
        if (!url || !T.transport?.isActive() || url.startsWith("blob:") || url.startsWith("data:")) return url;
        return (await T.api.mediaUrl(url)) || url;
    }

    async function open(file, { inChat = false } = {}) {
        close();

        const name = file.name || t("file");
        const url = await resolveMediaUrl(String(file.url || ""));
        const kind = kindOf(file.mime, name);
        const isDocument = inChat && kind === "markdown";
        const isText = kind === "text" || kind === "markdown";
        const body = T.h("div", { class: "fv-body" });

        if (kind === "image") {
            body.append(T.h("img", { class: "fv-media fv-img", src: url, alt: name }));
        } else if (kind === "video") {
            body.append(T.h("video", { class: "fv-media", src: url, controls: true, playsinline: true }));
        } else if (kind === "audio") {
            body.append(T.h("audio", { class: "fv-audio", src: url, controls: true }));
        } else if (kind === "pdf") {
            body.append(T.h("iframe", { class: "fv-frame", src: inlineUrl(url), title: name }));
        } else if (!isText || !url) {
            body.append(fallbackPane(name, isDocument));
        }

        const download = url ? T.h("a", { class: "btn ghost", href: url, download: name, text: t("fvDownload"), rel: "noopener" }) : null;
        const tab = url ? T.h("a", { class: "btn ghost", href: url, target: "_blank", rel: "noopener", text: t("fvOpenTab") }) : null;
        const closeLabel = t(isDocument ? "back" : "close");
        const closeButton = T.h("button", { class: "btn-icon", "data-tip": closeLabel, "aria-label": closeLabel, onclick: close }, [
            T.icon(isDocument ? "arrow-left" : "x"),
        ]);
        const header = T.h("div", { class: "fv-head" }, [
            isDocument ? closeButton : null,
            T.h("div", { class: "fv-title", text: name, title: name }),
            T.h("div", { class: "fv-tools" }, isDocument ? [download] : [download, tab, closeButton]),
        ]);
        const panel = isDocument
            ? T.h("section", { class: "fv-document", "aria-label": name }, [header, body])
            : T.h("div", { class: "fv-overlay", role: "dialog", "aria-modal": "true", "aria-label": name }, [
                  T.h("div", { class: "fv-card" }, [header, body]),
              ]);
        const covered = isDocument ? [...chat.children].filter((el) => !el.inert) : [];
        const request = isText && url ? new AbortController() : null;
        preview = { panel, request, covered, opener: document.activeElement };
        for (const el of covered) el.inert = true;
        if (isDocument) chat.append(panel);
        else {
            panel.addEventListener("click", (e) => {
                if (e.target === panel) close();
            });
            document.body.append(panel);
            document.body.classList.add("viewer-open");
        }
        closeButton.focus({ preventScroll: true });
        if (request) void loadText(body, { name, url, isDocument, signal: request.signal });
    }

    function closeDocument() {
        if (preview?.panel.parentElement === chat) close();
    }

    T.state.on("current", closeDocument);
    window.addEventListener("popstate", closeDocument);
    document.addEventListener(
        "keydown",
        (e) => {
            if (e.key === "Escape" && preview) {
                e.stopImmediatePropagation();
                e.preventDefault();
                close();
            }
        },
        true,
    );

    T.viewer = { open, close, isOpen: () => !!preview };
})(window.Taby);
