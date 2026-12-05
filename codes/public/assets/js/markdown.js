((T) => {
    "use strict";

    let ready = false;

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
                    node.setAttribute("target", "_blank");
                    node.setAttribute("rel", "noopener noreferrer");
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

    function render(text, opt) {
        const o = opt || {};
        const box = T.h("div", { class: `md${o.extraClass ? ` ${o.extraClass}` : ""}` });
        const src = String(text == null ? "" : text);
        init();

        let html = null;
        if (ready) {
            try {
                html = DOMPurify.sanitize(marked.parse(fixCjkEmphasis(src)));
            } catch (_) {
                html = null;
            }
        }
        if (html != null) {
            box.innerHTML = html;
        } else {
            box.textContent = src;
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

    function stripPreview(text) {
        let s = String(text || "");
        if (!s) return "";
        s = s.replace(/(^|\n)[ \t]*```[\s\S]*?(\n[ \t]*```|$)/g, `$1 ${PREVIEW_CODE} `);
        s = s.replace(PREVIEW_TABLE_RE, `$1 ${PREVIEW_TABLE} `);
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
