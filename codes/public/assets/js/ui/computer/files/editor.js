((T) => {
    "use strict";
    T.compFiles ??= {};
    const F = T.compFiles;
    const t = (k, v) => T.i18n.t(k, v);

    let textCache = null;

    function infoRow(label, value) {
        return T.h("div", { class: "cf-info-row" }, [
            T.h("span", { class: "cf-info-label", text: label }),
            T.h("span", { class: "cf-info-value", text: value || "" }),
        ]);
    }

    function previewHead(entry, actions) {
        return T.h("div", { class: "cf-preview-head" }, [
            T.h("div", { class: "cf-preview-title" }, [
                T.icon(entry?.kind === "dir" ? "folder" : "file", "cf-ico"),
                T.h("span", { class: "cf-preview-name", text: entry?.name || "" }),
            ]),
            T.h("div", { class: "cf-preview-actions" }, actions || []),
            T.h(
                "button",
                {
                    class: "btn-icon cf-tool cf-preview-close",
                    type: "button",
                    "data-tip": t("close"),
                    "aria-label": t("close"),
                    onclick: () => void F.closePreview(),
                },
                [T.icon("x")],
            ),
        ]);
    }

    function actionBtn(icon, label, onclick, cls = "") {
        return T.h("button", { class: `btn-icon cf-tool${cls ? ` ${cls}` : ""}`, type: "button", "data-tip": label, "aria-label": label, onclick }, [
            T.icon(icon),
        ]);
    }

    function downloadLink(entry, inline) {
        const href = T.api.containerFileHref(entry.path, inline);
        return T.h(
            "a",
            {
                class: "btn-icon cf-tool",
                href,
                download: inline ? null : entry.name || "",
                target: inline ? "_blank" : null,
                rel: inline ? "noopener" : null,
                "data-tip": t("filesDownload"),
                "aria-label": t("filesDownload"),
                onclick(e) {
                    if (!T.transport?.isActive()) return;
                    e.preventDefault();
                    if (inline) {
                        void T.api.mediaUrl(href).then((url) => {
                            if (url) window.open(url, "_blank", "noopener");
                        });
                    } else void F.download(entry.path);
                },
            },
            [T.icon("download")],
        );
    }

    F.renderPreview = () => {
        const wrap = F.els?.preview;
        if (!wrap) return;
        wrap.replaceChildren();
        const s = F.state;
        const has = s.mode === "trash" ? s.selection.size > 0 : Boolean(s.preview);
        F.els.wrap?.classList.toggle("has-preview", has);

        if (s.mode === "trash") {
            renderTrashPreview(wrap);
            return;
        }

        const entry = s.preview;
        if (!entry) {
            wrap.append(T.h("div", { class: "cf-preview-hint" }, [T.h("p", { text: t("filesPickHint") })]));
            return;
        }

        if (entry.kind === "dir") {
            wrap.append(
                previewHead(entry, [actionBtn("folder", t("filesOpenFolder"), () => void F.openPath(entry.path))]),
                T.h("div", { class: "cf-info" }, [
                    infoRow(t("filesKind"), t("filesKindFolder")),
                    infoRow(t("filesModified"), F.formatDate(entry.mtime)),
                    infoRow(t("filesPath"), entry.path),
                ]),
            );
            return;
        }

        if (s.editor && s.editor.path === entry.path) {
            renderEditor(wrap, entry);
            return;
        }

        renderFile(wrap, entry);
    };

    function renderFile(wrap, entry) {
        const actions = [downloadLink(entry, false)];
        if (!F.readOnly && isTextEditable(entry) && textCache?.path === entry.path && !textCache.binary && !textCache.truncated) {
            actions.unshift(actionBtn("pencil", t("filesEdit"), () => F.startEdit(entry)));
        }
        wrap.append(previewHead(entry, actions));

        const body = T.h("div", { class: "cf-preview-body" });
        wrap.append(body);

        const info = T.h("div", { class: "cf-info" });
        wrap.append(info);

        const inline = T.api.containerFileHref(entry.path, true);
        const attachSrc = (el) => {
            if (T.transport?.isActive()) {
                void T.api.mediaUrl(inline).then((url) => {
                    if (url) el.src = url;
                });
            } else el.src = inline;
            return el;
        };

        if (F.isImage(entry.name)) {
            body.append(attachSrc(T.h("img", { class: "cf-preview-img", alt: entry.name || "", loading: "lazy" })));
            fillInfo(info, entry, t("filesKindFile"));
            return;
        }
        if (F.isPdf(entry.name)) {
            body.append(attachSrc(T.h("iframe", { class: "cf-preview-frame", title: entry.name || "" })));
            fillInfo(info, entry, t("filesKindFile"));
            return;
        }
        if (F.isMedia(entry.name)) {
            const tag = F.isAudio(entry.name) ? "audio" : "video";
            body.append(attachSrc(T.h(tag, { class: "cf-preview-media", controls: true, preload: "metadata" })));
            fillInfo(info, entry, t("filesKindFile"));
            return;
        }

        const note = T.h("div", { class: "cf-filenote", text: t("computerFilesLoading") });
        const pre = T.h("pre", { class: "cf-preview-text" });
        body.append(note, pre);
        fillInfo(info, entry, t("filesKindFile"));
        void loadText(entry, note, pre);
    }

    function fillInfo(info, entry, kindLabel) {
        info.replaceChildren(
            infoRow(t("filesKind"), kindLabel),
            infoRow(t("filesSize"), entry.kind === "file" ? T.util.formatSize(entry.size) : ""),
            infoRow(t("filesModified"), F.formatDate(entry.mtime)),
            infoRow(t("filesPath"), entry.path),
        );
    }

    function isTextEditable(entry) {
        if (entry?.kind !== "file") return false;
        if (F.isImage(entry.name) || F.isPdf(entry.name) || F.isMedia(entry.name)) return false;
        return !/\.(zip|gz|tar|7z|rar|exe|dll|so|dylib|woff2?|ttf|otf|ico|class|jar|wasm|bin|dat|db|sqlite)$/i.test(entry.name || "");
    }

    async function loadText(entry, note, pre) {
        const r = await F.readText(entry);
        if (!r) return;
        if (F.state.preview?.path !== entry.path) return;
        if (r.error) {
            note.textContent = r.error;
            return;
        }
        textCache = { path: entry.path, text: String(r.text ?? ""), truncated: Boolean(r.truncated), binary: Boolean(r.binary) };
        if (r.binary) {
            note.textContent = t("computerFilesBinary");
            note.append(downloadLink(entry, false));
            return;
        }
        pre.textContent = String(r.text ?? "");
        note.remove();
        if (r.truncated) {
            pre.after(T.h("div", { class: "cf-filenote", text: t("computerFilesTruncated") }));
        }
        if (!F.readOnly && isTextEditable(entry) && !r.truncated && !F.state.editor) {
            F.els.preview.querySelector(".cf-preview-actions")?.prepend(actionBtn("pencil", t("filesEdit"), () => F.startEdit(entry)));
        }
        F.renderFoot();
    }

    function renderEditor(wrap, entry) {
        const s = F.state;
        const ed = s.editor;
        const textarea = T.h("textarea", {
            class: "cf-editor",
            spellcheck: "false",
            "aria-label": t("filesEdit"),
            readonly: F.readOnly,
            oninput(e) {
                ed.text = e.target.value;
                ed.dirty = ed.text !== ed.original;
                saveBtn.disabled = !ed.dirty || F.readOnly;
            },
            onkeydown(e) {
                e.stopPropagation();
                if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
                    e.preventDefault();
                    void F.saveEdit();
                } else if (e.key === "Escape") {
                    e.preventDefault();
                    void F.cancelEdit();
                }
            },
        });
        textarea.value = ed.text;
        const saveBtn = T.h("button", {
            class: "btn cf-editor-save",
            type: "button",
            text: t("filesSave"),
            disabled: !ed.dirty || F.readOnly,
            onclick: () => void F.saveEdit(),
        });
        const cancelBtn = T.h("button", { class: "btn cf-editor-cancel", type: "button", text: t("cancel"), onclick: () => void F.cancelEdit() });
        wrap.append(
            previewHead(entry, [T.h("span", { class: `cf-editor-dot${ed.dirty ? " on" : ""}`, "aria-hidden": "true" })]),
            T.h("div", { class: "cf-preview-body cf-editor-body" }, [textarea]),
            T.h("div", { class: "cf-editor-bar" }, [saveBtn, cancelBtn]),
        );
        if (!F.readOnly) {
            textarea.focus({ preventScroll: true });
            textarea.setSelectionRange(textarea.value.length, textarea.value.length);
        }
    }

    F.startEdit = (entry) => {
        if (F.readOnly) return;
        const cache = textCache;
        if (!cache || cache.path !== entry.path || cache.binary) return;
        F.state.editor = { path: entry.path, text: cache.text, original: cache.text, mtime: entry.mtime, dirty: false };
        F.renderPreview();
    };

    F.cancelEdit = async () => {
        const ed = F.state.editor;
        if (!ed) return;
        if (ed.dirty) {
            const ok = await T.confirm({ title: t("filesDiscardTitle"), text: t("filesDiscardText"), confirmLabel: t("filesDiscard"), danger: true });
            if (!ok) return;
        }
        F.state.editor = null;
        F.renderPreview();
    };

    F.saveEdit = async (overwrite) => {
        const ed = F.state.editor;
        if (!ed || F.readOnly) return;
        F.setStatus(t("filesSaving"));
        try {
            const r = await T.api.containerWriteText(ed.path, ed.text, overwrite ? undefined : ed.mtime);
            const entry = F.state.entries.find((e) => e.path === ed.path);
            if (entry) {
                if (r?.mtime) entry.mtime = r.mtime;
                if (Number.isFinite(r?.size)) entry.size = r.size;
            }
            F.state.editor = null;
            textCache = null;
            F.state.preview = entry || F.state.preview;
            F.setStatus(t("filesSaved"));
            F.renderList();
            F.syncRowSelection();
            F.renderPreview();
        } catch (err) {
            if (err?.payload?.error === "conflict") {
                const ok = await T.confirm({
                    title: t("filesConflictTitle"),
                    text: t("filesConflictText"),
                    confirmLabel: t("filesOverwrite"),
                    danger: true,
                });
                if (ok) void F.saveEdit(true);
                return;
            }
            F.setStatus(F.errorText(err, t("filesActionFailed")));
        }
    };

    function renderTrashPreview(wrap) {
        const s = F.state;
        const ids = s.selection;
        const items = (s.trash?.items || []).filter((it) => ids.has(it.id));
        if (!items.length) {
            wrap.append(T.h("div", { class: "cf-preview-hint" }, [T.h("p", { text: t("filesPickHint") })]));
            return;
        }
        const first = items[0];
        const head = T.h("div", { class: "cf-preview-head" }, [
            T.h("div", { class: "cf-preview-title" }, [
                T.icon(first.kind === "dir" ? "folder" : "file", "cf-ico"),
                T.h("span", { class: "cf-preview-name", text: items.length > 1 ? t("filesSelectedCountShort", { n: items.length }) : first.name }),
            ]),
            T.h(
                "div",
                { class: "cf-preview-actions" },
                F.readOnly
                    ? []
                    : [
                          actionBtn("restore", t("filesRestore"), () => void F.restoreSelection()),
                          actionBtn("trash", t("filesDeleteForever"), () => void F.purgeSelection(), "danger"),
                      ],
            ),
        ]);
        wrap.append(head);
        if (items.length > 1) {
            const list = T.h("div", { class: "cf-trash-list" });
            for (const item of items) list.append(T.h("div", { class: "cf-info-value", text: item.name }));
            wrap.append(T.h("div", { class: "cf-preview-body" }, [list]));
            return;
        }
        const info = T.h("div", { class: "cf-info" }, [
            infoRow(t("filesKind"), first.kind === "dir" ? t("filesKindFolder") : t("filesKindFile")),
            first.kind === "file" ? infoRow(t("filesSize"), T.util.formatSize(first.size || 0)) : null,
            infoRow(t("filesOriginalPath"), first.originalPath),
            infoRow(t("filesTrashDeletedAt"), F.formatDate(first.deletedAt)),
        ]);
        wrap.append(info);
    }
})(window.Taby);
