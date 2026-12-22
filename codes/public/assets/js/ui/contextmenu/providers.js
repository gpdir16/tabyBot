((T) => {
    "use strict";

    T.ctxCtx ??= {};
    const C = T.ctxCtx;
    const t = (k, v) => T.i18n.t(k, v);

    function editableEl(target) {
        const el = target?.closest?.(C.EDITABLE);
        if (!el || el.disabled) return null;
        const mode = el.getAttribute("contenteditable");
        const ce = mode != null && mode !== "false";
        return { el, ce, readOnly: !!el.readOnly };
    }

    function editSelection(info) {
        if (info.ce) {
            const sel = window.getSelection();
            return sel && !sel.isCollapsed && info.el.contains(sel.anchorNode);
        }
        return info.el.selectionEnd > info.el.selectionStart;
    }

    function insertEditableText(info, text) {
        const el = info.el;
        if (info.ce) {
            el.focus();
            document.execCommand("insertText", false, text);
            return;
        }
        const s = el.selectionStart ?? el.value.length;
        const epos = el.selectionEnd ?? s;
        el.value = el.value.slice(0, s) + text + el.value.slice(epos);
        el.selectionStart = el.selectionEnd = s + text.length;
        el.dispatchEvent(new Event("input", { bubbles: true }));
    }

    function editableItems(info) {
        const el = info.el;
        const hasSel = editSelection(info);
        const items = [];
        if (hasSel && !info.readOnly) {
            items.push({
                label: t("cut"),
                onSelect() {
                    if (info.ce) {
                        document.execCommand("cut");
                        return;
                    }
                    T.copyText(el.value.slice(el.selectionStart, el.selectionEnd));
                    insertEditableText(info, "");
                },
            });
        }
        if (hasSel) {
            items.push({
                label: t("copy"),
                icon: "copy",
                onSelect() {
                    if (info.ce) document.execCommand("copy");
                    else T.copyText(el.value.slice(el.selectionStart, el.selectionEnd));
                },
            });
        }
        if (!info.readOnly) {
            items.push({
                label: t("paste"),
                onSelect() {
                    if (!navigator.clipboard?.readText) {
                        T.toast.show("error", t("clipboardBlocked"));
                        return;
                    }
                    navigator.clipboard
                        .readText()
                        .then((text) => {
                            if (text) insertEditableText(info, text);
                        })
                        .catch(() => T.toast.show("error", t("clipboardBlocked")));
                },
            });
        }
        items.push({
            label: t("selectAll"),
            onSelect() {
                el.focus();
                if (info.ce) selectContents(el);
                else el.select();
            },
        });
        return items;
    }

    function selectContents(el) {
        const range = document.createRange();
        range.selectNodeContents(el);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
    }

    function openImage(img) {
        const src = img.currentSrc || img.src;
        if (!src) return;
        if (T.viewer) {
            T.viewer.open({ name: img.alt || t("file"), mime: "image/*", url: src });
            return;
        }
        try {
            window.open(src, "_blank", "noopener");
        } catch {
            // 팝업이 막혀도 동작에는 영향이 없다
        }
    }

    C.selectingRow = null;

    function startTextSelection(row, textEl) {
        endTextSelection();
        C.selectingRow = row;
        row.classList.add("selecting");
        selectContents(textEl);
    }

    function endTextSelection() {
        C.selectingRow?.classList.remove("selecting");
        C.selectingRow = null;
    }

    function messageSpec(target) {
        const row = target?.closest?.(".msg-row");
        if (!row) return null;
        const items = [];
        const link = target.closest("a[href]");
        if (link?.href && link.getAttribute("href") !== "#") {
            items.push({ label: t("copyLink"), icon: "copy", onSelect: () => void T.copyText(link.href) });
        }
        const img = target.closest("img");
        if (img && (img.closest(".md") || img.classList.contains("thumb"))) {
            items.push({ label: t("openImage"), icon: "eye", onSelect: () => openImage(img) });
        }
        const textEl = row.querySelector(".bubble-text, .md");
        const plain = textEl?.cloneNode(true);
        for (const n of plain?.querySelectorAll(".codeblock-head, .msg-time") ?? []) n.remove();
        const text = String(plain?.textContent || "");
        if (text.trim()) {
            if (items.length) items.push({ sep: true });
            items.push({ label: t("copyMessage"), icon: "copy", onSelect: () => void T.copyText(text) });
            items.push({ label: t("selectText"), icon: "text-select", onSelect: () => startTextSelection(row, textEl) });
        }
        if (!items.length) return null;
        return { items, source: target.closest(".bubble, .thumb, .file-attachment") || row.querySelector(".bubble") };
    }

    function attachedSpec(target) {
        for (let el = target; el && el !== document.body; el = el.parentElement) {
            const own = C.attached.get(el);
            if (!own) continue;
            const items = (typeof own === "function" ? own() : own) || [];
            if (items.length) return { source: el, items };
        }
        return null;
    }

    function validLink(target) {
        const link = target.closest("a[href]");
        return link?.href && link.getAttribute("href") !== "#" ? link : null;
    }

    function resolve(target, touch) {
        if (!(target instanceof Element)) return null;
        const ed = editableEl(target);
        if (ed) return touch ? { items: editableItems(ed) } : null;

        const sel = String(window.getSelection()?.toString() || "");
        if (sel && !touch) return null;

        const attached = attachedSpec(target);
        if (attached) return attached;

        if (!touch && (target.closest("img, video, audio") || validLink(target))) return null;

        for (const provide of C.providers) {
            const spec = provide(target, touch);
            if (spec) return spec;
        }

        const msg = messageSpec(target);
        if (msg) return msg;

        const link = validLink(target);
        if (link) return touch ? { items: [{ label: t("copyLink"), icon: "copy", onSelect: () => void T.copyText(link.href) }] } : null;
        return null;
    }

    C.endTextSelection = endTextSelection;
    C.resolve = resolve;
})(window.Taby);
