((T) => {
    "use strict";

    let ready = false;

    const DOCUMENT_SANITIZE = {
        RETURN_DOM_FRAGMENT: true,
        ALLOW_DATA_ATTR: false,
        ALLOW_ARIA_ATTR: false,
        ALLOWED_TAGS:
            "a b blockquote br code del details div em h1 h2 h3 h4 h5 h6 hr i input li ol p pre s span strong summary table tbody td th thead tr ul".split(
                " ",
            ),
        ALLOWED_ATTR: ["align", "checked", "class", "disabled", "href", "open", "start", "title", "type"],
    };
    const CHAT_SANITIZE = {
        RETURN_DOM_FRAGMENT: false,
        ALLOW_DATA_ATTR: false,
        ALLOW_ARIA_ATTR: false,
        FORBID_ATTR: ["style", "id", "name", "form", "action", "method"],
        ALLOWED_TAGS:
            "a b blockquote br code del details div em h1 h2 h3 h4 h5 h6 hr i img input li ol p pre s span strong summary table tbody td th thead tr ul".split(
                " ",
            ),
        ALLOWED_ATTR: ["align", "alt", "checked", "class", "disabled", "height", "href", "open", "src", "start", "title", "type", "width"],
    };

    let highlightLoading = null;

    function loadHighlight() {
        if (typeof hljs !== "undefined") return Promise.resolve(true);
        if (!highlightLoading) {
            highlightLoading = new Promise((resolve) => {
                const script = document.createElement("script");
                script.src = "/assets/vendor/highlight.min.js";
                script.onload = () => resolve(typeof hljs !== "undefined");
                script.onerror = () => resolve(false);
                document.head.append(script);
            });
        }
        return highlightLoading;
    }

    function sanitizeUrl(value, image) {
        if (!value) return "";
        try {
            const url = new URL(String(value), document.baseURI);
            if (image) return /^(?:https?:|data:image\/|blob:)/i.test(url.protocol) ? String(value) : "";
            return /^(?:https?:|mailto:|tel:)/i.test(url.protocol) || url.origin === location.origin ? String(value) : "";
        } catch {
            return "";
        }
    }

    function init() {
        if (ready) return;
        if (typeof marked === "undefined" || typeof DOMPurify === "undefined") return;
        try {
            marked.use({ gfm: true, breaks: true });
            marked.use({
                walkTokens(token) {
                    if (token.type === "del") {
                        token.type = "text";
                        token.text = token.raw;
                        delete token.tokens;
                    }
                },
            });
            DOMPurify.addHook("afterSanitizeAttributes", (node) => {
                if (node.tagName === "A") {
                    const href = node.getAttribute("href");
                    if (href !== null) {
                        const safe = sanitizeUrl(href, false);
                        if (safe) node.setAttribute("href", safe);
                        else node.removeAttribute("href");
                    }
                    node.setAttribute("target", "_blank");
                    node.setAttribute("rel", "noopener noreferrer");
                } else if (node.tagName === "IMG") {
                    const src = node.getAttribute("src");
                    const safe = sanitizeUrl(src, true);
                    if (safe) node.setAttribute("src", safe);
                    else node.removeAttribute("src");
                } else if (node.tagName === "INPUT") {
                    if ((node.getAttribute("type") || "").toLowerCase() !== "checkbox") {
                        node.remove();
                        return;
                    }
                    node.setAttribute("disabled", "");
                }
            });
        } catch (_) {
            /* 벤더 초기화 실패 시에도 텍스트 폴백 동작 */
        }
        ready = true;
    }

    /* 이 marked 버전은 문장부호 뒤에 닫는 ** 를 두면 강조를 닫지 못한다(ZERO WIDTH SPACE를 넣어 우회).
       코드펜스와 인라인 코드 안은 건드리지 않는다. */
    function fixCjkEmphasis(src) {
        return src
            .split(/(```[\s\S]*?(?:```|$)|`[^`\n]*`)/g)
            .map((seg, i) => (i % 2 === 1 ? seg : seg.replace(/(?<=[\p{P}\p{S}])(?<!\*)\*\*(?!\*)(?=\p{L})/gu, "\u200B**")))
            .join("");
    }

    const TABLE_DELIMITER_ROW = /^[ \t]*\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/;

    function splitTableCells(line) {
        return line
            .trim()
            .replace(/^\|/, "")
            .replace(/\|$/, "")
            .split(/(?<!\\)\|/)
            .map((cell) => cell.trim());
    }

    function isPipeRow(line) {
        if (/^(?: {4}|\t)/.test(line)) return false;
        if (!line.includes("|")) return false;
        if (TABLE_DELIMITER_ROW.test(line)) return true;
        const cells = splitTableCells(line);
        return cells.length >= 2 && cells.some(Boolean);
    }

    function addTableDelimiters(src) {
        const lines = src.split("\n");
        const out = [];
        let fence = null;
        for (let i = 0; i < lines.length; i += 1) {
            const line = lines[i];
            const fenceMatch = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
            if (fenceMatch) {
                const marker = fenceMatch[1][0];
                if (!fence) fence = marker;
                else if (fence === marker) fence = null;
                out.push(line);
                continue;
            }
            out.push(line);
            if (fence || !isPipeRow(line) || TABLE_DELIMITER_ROW.test(line)) continue;
            const prev = i > 0 ? lines[i - 1] : undefined;
            if (prev !== undefined && isPipeRow(prev)) continue;
            const next = lines[i + 1];
            if (next === undefined || !isPipeRow(next) || TABLE_DELIMITER_ROW.test(next)) continue;
            out.push(`| ${Array(splitTableCells(line).length).fill("---").join(" | ")} |`);
        }
        return out.join("\n");
    }

    function render(text, opt) {
        const o = opt || {};
        const box = T.h("div", { class: `md${o.extraClass ? ` ${o.extraClass}` : ""}` });
        const src = String(text == null ? "" : text);
        init();

        let content = null;
        if (ready) {
            try {
                content = DOMPurify.sanitize(marked.parse(fixCjkEmphasis(addTableDelimiters(src))), o.document ? DOCUMENT_SANITIZE : CHAT_SANITIZE);
            } catch {
                content = null;
            }
        }
        if (content == null) {
            box.textContent = src;
        } else if (o.document) {
            for (const el of content.querySelectorAll("[class]")) {
                if (!el.matches("pre > code") || !/^language-[\w+#.-]+$/.test(el.className)) el.removeAttribute("class");
            }
            for (const input of content.querySelectorAll("input")) {
                if (input.type === "checkbox") input.disabled = true;
                else input.remove();
            }
            box.append(content);
        } else {
            box.innerHTML = content;
        }

        enhanceCodeBlocks(box, o.highlight !== false);
        return box;
    }

    function enhanceCodeBlocks(container, highlight) {
        container.querySelectorAll("pre > code").forEach((code) => {
            const pre = code.parentElement;
            if (!pre || pre.parentElement.closest(".codeblock-head")) return;

            const m = /language-([\w+#.-]+)/.exec(code.className || "");
            const langName = m ? m[1] : "text";

            const copyBtn = T.h("button", {
                class: "code-copy",
                "data-tip": T.i18n.t("copy"),
                "aria-label": T.i18n.t("copy"),
                onclick() {
                    const ok = T.copyText(code.textContent || "");
                    Promise.resolve(ok).then((done) => {
                        if (!done) return;
                        copyBtn.classList.add("copied");
                        setTimeout(() => copyBtn.classList.remove("copied"), 1200);
                    });
                },
            });
            copyBtn.append(T.icon("copy", "ic-copy"), T.icon("check", "ic-check"));

            const head = T.h("div", { class: "codeblock-head" }, [T.h("span", { class: "code-lang", text: langName }), copyBtn]);
            const block = T.h("div", { class: "codeblock" });
            pre.replaceWith(block);
            block.append(head, pre);

            if (highlight && typeof hljs !== "undefined") {
                try {
                    hljs.highlightElement(code);
                } catch (_) {
                    /* 미지원 언어 무시 */
                }
            } else if (highlight) {
                void loadHighlight().then((ok) => {
                    if (!ok) return;
                    container.querySelectorAll("pre > code").forEach((node) => {
                        if (node.dataset.highlighted === "yes") return;
                        try {
                            hljs.highlightElement(node);
                        } catch (_) {
                            /* 미지원 언어 무시 */
                        }
                    });
                });
            }
        });
    }

    const PREVIEW_TABLE = "\uE000";
    const PREVIEW_CODE = "\uE001";
    const PREVIEW_IMAGE = "\uE002";
    const PREVIEW_ICONS = { [PREVIEW_TABLE]: "table", [PREVIEW_CODE]: "code", [PREVIEW_IMAGE]: "image" };
    const TABLE_CELL = "[ \\t]*:?-+:?[ \\t]*";
    const TABLE_DELIM = `(?:\\|${TABLE_CELL}(?:\\|${TABLE_CELL})*\\|?|${TABLE_CELL}(?:\\|${TABLE_CELL})+\\|?)`;
    const PREVIEW_TABLE_RE = new RegExp(
        `(^|\\n)[ \\t]*[^\\n]*\\|[^\\n]*\\n[ \\t]*${TABLE_DELIM}[ \\t]*(?=\\n|$)(?:\\n[ \\t]*[^\\n]*\\|[^\\n]*)*`,
        "g",
    );
    const PREVIEW_PIPE_TABLE_RE = /(^|\n)[ \t]*\|[^\n]*\|[ \t]*(?=\n[ \t]*\|[^\n]*\|)(?:\n[ \t]*\|[^\n]*\|[ \t]*)+/g;

    function stripPreview(text) {
        let s = String(text || "");
        if (!s) return "";
        s = s.replace(/(^|\n)[ \t]*```[\s\S]*?(\n[ \t]*```|$)/g, `$1 ${PREVIEW_CODE} `);
        s = s.replace(PREVIEW_TABLE_RE, `$1 ${PREVIEW_TABLE} `);
        s = s.replace(PREVIEW_PIPE_TABLE_RE, `$1 ${PREVIEW_TABLE} `);
        s = s.replace(/\|[^\n]*\|[ \t]*:?-{2,}:?[ \t]*\|[^\n]*/g, ` ${PREVIEW_TABLE} `);
        s = s.replace(/`([^`]+)`/g, "$1");
        s = s.replace(/!\[[^\]]*\]\([^)]*\)/g, ` ${PREVIEW_IMAGE} `);
        s = s.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");
        s = s.replace(/(\*\*|__)([^*_\n]+)\1/g, "$2");
        s = s.replace(/([*_])([^*_\n]+)\1/g, "$2");
        s = s.replace(/~~(.*?)~~/g, "$1");
        s = s.replace(/(^|\s)#{1,6}\s+/g, "$1");
        s = s.replace(/(^|\s)>\s+/g, "$1");
        s = s.replace(/(^|\s)[-*+]\s+/g, "$1");
        s = s.replace(/(^|\s)\d+\.\s+/g, "$1");
        return s.replace(/\s+/g, " ").trim();
    }

    function previewNodes(text) {
        return String(text || "")
            .split(/([\uE000-\uE002])/)
            .filter(Boolean)
            .map((part) => (PREVIEW_ICONS[part] ? T.icon(PREVIEW_ICONS[part], "pv-icon") : document.createTextNode(part)));
    }
    function previewPlain(text) {
        return String(text || "")
            .replace(/[\uE000-\uE002]/g, " ")
            .replace(/\s+/g, " ")
            .trim();
    }

    T.md = { render, stripPreview, previewNodes, previewPlain };
})(window.Taby);
