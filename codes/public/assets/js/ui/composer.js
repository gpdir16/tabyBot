((T) => {
    "use strict";

    const { state } = T;
    const t = (k) => T.i18n.t(k);

    const box = document.getElementById("composer");
    const chipsEl = document.getElementById("chips");
    const input = document.getElementById("composerInput");
    const btnSend = document.getElementById("btnSend");
    const btnAttach = document.getElementById("btnAttach");
    const btnHandoff = document.getElementById("btnHandoff");
    const fileInput = document.getElementById("fileInput");
    const dropOverlay = document.getElementById("dropOverlay");

    const MAX_UPLOAD_BYTES = 1024 * 1024 * 1024;
    const DRAFT_PREFIX = "tabybot.composerDraft.";

    const touchMq = window.matchMedia?.("(max-width: 860px)");
    const coarsePointer = window.matchMedia?.("(pointer: coarse)");

    let attachments = [];
    let handoffTo = null;
    let handMenu = null;
    let dragDepth = 0;
    let draftId = null;
    let editing = null;
    let editingHasAttachments = false;
    let replyTo = null;
    const drafts = new Map();
    const HOME_DRAFT = "__home__";

    let draftTimer = 0;
    let growPending = false;
    function grow() {
        if (input.offsetParent === null) {
            growPending = true;
            return;
        }
        input.style.height = "auto";
        input.style.height = `${Math.min(input.scrollHeight, 200)}px`;
        box.classList.toggle("multiline", input.scrollHeight > 40 || attachments.length > 0 || !!handoffTo || !!replyTo);
    }

    function updateSendState() {
        const uploading = attachments.some((a) => a.uploading);
        const hasText = !!input.value.trim() || (editing && editingHasAttachments);
        btnSend.disabled = uploading || (!hasText && !attachments.length);
    }

    function updateComposerChrome() {
        const todo = T.todosUI?.isOpen?.();
        btnAttach.classList.toggle("hidden", !!todo || !!editing);
        input.placeholder = editing ? t("editMessagePlaceholder") : todo ? t("todosQuickAdd") : t("sendPlaceholder");
    }

    function replyName(reply) {
        if (reply.role === "user") return t("you");
        return String(reply.name || "").trim() || t("assistant");
    }

    function renderChips() {
        chipsEl.textContent = "";
        const hand = handoffTo && T.todosUI?.isOpen?.() ? handoffTo : null;
        chipsEl.classList.toggle("hidden", !attachments.length && !hand && !editing && !replyTo);
        btnHandoff.classList.toggle("has", !!hand);
        btnHandoff.setAttribute("aria-expanded", handMenu ? "true" : "false");
        if (editing) {
            chipsEl.append(
                T.h("div", { class: "chip cm-edit" }, [
                    T.h("span", { text: t(editingHasAttachments ? "editingMessageWithFiles" : "editingMessage") }),
                    T.h(
                        "button",
                        {
                            class: "chip-x",
                            "aria-label": t("cancel"),
                            onpointerdown: (e) => e.preventDefault(),
                            onmousedown: (e) => e.preventDefault(),
                            onclick(e) {
                                e.stopPropagation();
                                cancelEdit();
                            },
                        },
                        [T.icon("x")],
                    ),
                ]),
            );
        }
        if (replyTo) {
            chipsEl.append(
                T.h("div", { class: "chip cm-reply" }, [
                    T.icon("reply", "icon-sm"),
                    T.h("span", { class: "cm-reply-text", text: `${replyName(replyTo)}: ${replyTo.text}` }),
                    T.h(
                        "button",
                        {
                            class: "chip-x",
                            "aria-label": t("cancelReply"),
                            onpointerdown: (e) => e.preventDefault(),
                            onmousedown: (e) => e.preventDefault(),
                            onclick(e) {
                                e.stopPropagation();
                                cancelReply();
                            },
                        },
                        [T.icon("x")],
                    ),
                ]),
            );
        }
        if (hand) {
            const chip = T.h("div", { class: "chip cm-hand" }, [
                T.h("span", { class: "td-dot", style: `background:${hand.color || "var(--accent)"}` }),
                T.h("span", { class: "cm-hand-name", text: hand.name }),
                T.h(
                    "button",
                    {
                        class: "chip-x",
                        "aria-label": t("todosUnassign"),
                        onclick(e) {
                            e.stopPropagation();
                            handoffTo = null;
                            renderChips();
                            grow();
                        },
                    },
                    [T.icon("x")],
                ),
            ]);
            chipsEl.append(chip);
        }
        for (const a of attachments) {
            const chip = T.h("div", { class: "chip" });
            const preview = a.mime?.startsWith("image/")
                ? T.h("img", { alt: a.name || "" })
                : T.h("div", { class: "chip-file", title: a.name || t("file") }, [
                      T.h("strong", { class: "chip-file-name", text: a.name || t("file") }),
                      T.h("span", {
                          class: "chip-file-meta",
                          text: `${T.util.fileType(a.mime, a.name)}${T.util.formatSize(a.size) ? ` · ${T.util.formatSize(a.size)}` : ""}`,
                      }),
                  ]);
            preview.addEventListener("click", () => {
                if (T.viewer) {
                    T.viewer.open({ name: a.name || t("file"), mime: a.mime, url: a.objUrl });
                    return;
                }
                if (T.transport?.isActive() && a.objUrl && !a.objUrl.startsWith("blob:")) {
                    T.api.mediaUrl(a.objUrl).then((url) => {
                        if (url) window.open(url, "_blank");
                    });
                    return;
                }
                try {
                    window.open(a.objUrl, "_blank");
                } catch {
                    // 팝업이 막혀도 동작에는 영향이 없다
                }
            });
            if (preview.tagName === "IMG") {
                if (T.transport?.isActive() && a.objUrl && !a.objUrl.startsWith("blob:")) {
                    T.api
                        .mediaUrl(a.objUrl)
                        .then((url) => {
                            if (url) preview.src = url;
                        })
                        .catch(() => {
                            /* 화면 표시를 건너뛴다 */
                        });
                } else preview.src = a.objUrl;
            }
            chip.append(preview);
            if (a.uploading) chip.append(T.h("div", { class: "spin-overlay" }, [T.h("div", { class: "spin" })]));
            chip.append(
                T.h(
                    "button",
                    {
                        class: "chip-x",
                        "aria-label": t("removeAttachment"),
                        onclick(e) {
                            e.stopPropagation();
                            removeAttachment(a);
                        },
                    },
                    [T.icon("x")],
                ),
            );
            chipsEl.append(chip);
        }
        grow();
        updateSendState();
    }

    function removeAttachment(a) {
        const i = attachments.indexOf(a);
        if (i > -1) attachments.splice(i, 1);
        try {
            URL.revokeObjectURL(a.objUrl);
        } catch {
            // 이미 해제된 URL이면 무시한다
        }
        renderChips();
    }

    function addFiles(files) {
        if (editing) return;
        if (T.todosUI?.isOpen?.()) {
            T.toast.show("info", t("todosNoAttach"));
            return;
        }
        for (const f of files) {
            if (!f.size) {
                T.toast.show("error", t("emptyFile"));
                continue;
            }
            if (f.size > MAX_UPLOAD_BYTES) {
                T.toast.show("error", t("fileTooLarge"));
                continue;
            }
            const a = {
                id: null,
                name: f.name || t("file"),
                mime: f.type || "application/octet-stream",
                size: f.size,
                objUrl: URL.createObjectURL(f),
                uploading: true,
            };
            attachments.push(a);
            renderChips();
            T.api
                .upload(f)
                .then((res) => {
                    if (!res || typeof res.id !== "string") throw new Error("invalid upload response");
                    a.id = res.id;
                    a.name = res.name || a.name;
                    a.mime = res.mime || a.mime;
                    a.size = f.size;
                    a.uploading = false;
                    renderChips();
                })
                .catch((err) => {
                    T.toast.show("error", err?.status === 413 ? t("fileTooLarge") : T.api.errorText(err, t("uploadFailed")));
                    removeAttachment(a);
                });
        }
    }

    function syncMode() {
        const todo = T.todosUI?.isOpen?.();
        if (todo && editing) cancelEdit();
        box.classList.toggle("todo", !!todo);
        updateComposerChrome();
        btnHandoff.classList.toggle("hidden", !todo);
        if (!todo) closeHandMenu();
        renderChips();
        btnSend.querySelector("use")?.setAttribute("href", todo ? "#i-plus" : "#i-send");
        btnSend.setAttribute("aria-label", t(todo ? "todosQuickAdd" : "send"));
        btnSend.setAttribute("data-i18n-tip", todo ? "todosQuickAdd" : "send");
        btnSend.setAttribute("data-tip", t(todo ? "todosQuickAdd" : "send"));
        if (todo) input.maxLength = 200;
        else input.removeAttribute("maxlength");
        if (todo) loadDraft("__todos__");
        else loadDraft(state.state.currentId || null);
        grow();
        updateSendState();
    }

    function closeHandMenu() {
        if (!handMenu) return;
        handMenu.remove();
        handMenu = null;
        btnHandoff.setAttribute("aria-expanded", "false");
        document.removeEventListener("pointerdown", onHandPointer, true);
        document.removeEventListener("keydown", onHandKey, true);
    }
    function onHandPointer(e) {
        if (handMenu && !handMenu.contains(e.target) && !btnHandoff.contains(e.target)) closeHandMenu();
    }
    function onHandKey(e) {
        if (e.key === "Escape") {
            e.stopPropagation();
            closeHandMenu();
            btnHandoff.focus();
        }
    }
    function toggleHandMenu() {
        if (handMenu) {
            closeHandMenu();
            return;
        }
        const bots = (state.state.bots || []).filter((b) => b.id);
        if (!bots.length) return;
        if (handoffTo && !bots.some((b) => b.id === handoffTo.id)) {
            handoffTo = null;
            renderChips();
            grow();
        }
        const menu = T.h("div", { class: "menu cm-hand-menu", role: "menu" });
        if (handoffTo) {
            menu.append(
                T.h("button", {
                    role: "menuitem",
                    onclick(e) {
                        e.stopPropagation();
                        handoffTo = null;
                        closeHandMenu();
                        renderChips();
                        grow();
                        input.focus();
                    },
                    text: t("todosUser"),
                }),
            );
        }
        for (const b of bots) {
            menu.append(
                T.h(
                    "button",
                    {
                        role: "menuitem",
                        class: b.id === handoffTo?.id ? "on" : "",
                        onclick(e) {
                            e.stopPropagation();
                            handoffTo = { id: b.id, name: b.name, color: b.color };
                            closeHandMenu();
                            renderChips();
                            grow();
                            input.focus();
                        },
                    },
                    [T.h("span", { class: "td-dot", style: `background:${b.color || "var(--accent)"}` }), T.h("span", { text: b.name })],
                ),
            );
        }
        document.body.append(menu);
        handMenu = menu;
        btnHandoff.setAttribute("aria-expanded", "true");
        const r = btnHandoff.getBoundingClientRect();
        const w = menu.offsetWidth;
        const left = Math.min(Math.max(8, r.left), window.innerWidth - w - 8);
        menu.style.left = `${left}px`;
        menu.style.top = `${Math.max(8, r.top - menu.offsetHeight - 6)}px`;
        document.addEventListener("pointerdown", onHandPointer, true);
        document.addEventListener("keydown", onHandKey, true);
        menu.querySelector("button")?.focus();
        if (T.tooltip) T.tooltip.hide();
    }

    function startEdit({ conversationId, id, text, attachments: files, replyTo: reply = null }) {
        if (!conversationId || !id) return;
        if (editing?.id === id) {
            input.focus();
            return;
        }
        saveDraft();
        editing = { conversationId, id };
        replyTo = reply?.text ? { ...reply } : null;
        attachments = (Array.isArray(files) ? files : []).map((a) => ({
            id: a.id,
            name: a.name,
            mime: a.mime,
            size: a.size,
            objUrl: a.id ? T.api.fileHref(a.id) : a.url || a.objUrl || "",
            uploading: false,
        }));
        editingHasAttachments = attachments.length > 0;
        input.value = String(text || "");
        renderChips();
        grow();
        updateSendState();
        updateComposerChrome();
        input.focus();
        input.selectionStart = input.selectionEnd = input.value.length;
    }

    function cancelEdit() {
        if (!editing) return;
        editing = null;
        editingHasAttachments = false;
        replyTo = null;
        renderChips();
        grow();
        updateSendState();
        updateComposerChrome();
        input.focus();
    }

    function endEdit({ keepText }) {
        editing = null;
        editingHasAttachments = false;
        replyTo = null;
        if (!keepText) {
            input.value = "";
            attachments = [];
        }
        renderChips();
        grow();
        updateSendState();
        updateComposerChrome();
        input.focus();
    }

    async function sendEdited() {
        const target = editing;
        const ok = await sendChat();
        if (editing !== target) return;
        if (ok) endEdit({ keepText: false });
    }

    async function sendTodo() {
        const text = input.value.trim();
        if (!text) return;
        if (handoffTo && !(state.state.bots || []).some((b) => b.id === handoffTo.id)) {
            handoffTo = null;
            renderChips();
            grow();
            T.toast.show("error", t("todosAssigneeRemoved"));
            return;
        }
        const handId = handoffTo?.id || null;
        input.value = "";
        grow();
        updateSendState();
        const ok = await T.todosUI.addFromComposer(text, handId);
        if (!ok) {
            if (T.todosUI?.isOpen?.()) {
                const cur = input.value.trim();
                restore(cur && cur !== text ? `${cur}\n${text}` : text, []);
                input.focus();
            } else {
                drafts.set("__todos__", { text, attachments: [] });
            }
        } else {
            if (draftId) {
                drafts.delete(draftId);
                writeStoredDraft(draftId, "");
            }
            input.focus();
        }
    }

    async function sendChat() {
        const text = input.value.trim();
        const readyAtts = attachments
            .filter((a) => !a.uploading)
            .map((a) => ({ id: a.id, name: a.name, mime: a.mime, size: a.size, objUrl: a.objUrl }));
        if (!text && !readyAtts.length) return false;
        if (attachments.some((a) => a.uploading)) return false;

        input.value = "";
        const sent = attachments;
        const sentKey = draftId;
        const sentReply = replyTo;
        attachments = [];
        replyTo = null;
        renderChips();
        grow();

        const ok = await T.chat.submitMessage({ text, attachments: readyAtts, replyTo: sentReply });
        if (!ok) {
            restore(text, sent, sentReply);
        } else {
            for (const a of sent) {
                try {
                    URL.revokeObjectURL(a.objUrl);
                } catch {
                    // 이미 해제된 URL이면 무시한다
                }
            }
            if (sentKey) {
                drafts.delete(sentKey);
                writeStoredDraft(sentKey, "");
            }
            if (state.state.currentId) {
                drafts.delete(state.state.currentId);
                writeStoredDraft(state.state.currentId, "");
            }
        }
        input.focus();
        return ok;
    }

    function send() {
        if (btnSend.disabled) return;
        if (editing) return sendEdited();
        if (T.todosUI?.isOpen?.()) return sendTodo();
        return sendChat();
    }

    function restore(text, atts, reply) {
        input.value = text;
        attachments = atts.filter((a) => a.id);
        replyTo = reply || null;
        renderChips();
        grow();
        input.focus();
        saveDraft();
    }

    function readStoredDraft(key) {
        try {
            return localStorage.getItem(DRAFT_PREFIX + key) || "";
        } catch {
            return "";
        }
    }

    function writeStoredDraft(key, text) {
        if (!key) return;
        try {
            if (text) localStorage.setItem(DRAFT_PREFIX + key, text);
            else localStorage.removeItem(DRAFT_PREFIX + key);
        } catch {
            // 저장소를 쓸 수 없는 환경에서는 저장하지 않는다
        }
    }

    function flushDraft() {
        if (draftTimer) {
            clearTimeout(draftTimer);
            draftTimer = 0;
        }
        if (!draftId) return;
        const d = drafts.get(draftId);
        if (d) writeStoredDraft(draftId, d.text);
    }

    function saveDraft() {
        if (!draftId) return;
        drafts.set(draftId, {
            text: input.value,
            attachments: attachments.slice(),
            replyTo: replyTo ? { ...replyTo } : null,
        });
        if (draftTimer) return;
        draftTimer = setTimeout(() => {
            draftTimer = 0;
            const key = draftId;
            const d = drafts.get(key);
            if (d) writeStoredDraft(key, d.text);
        }, 250);
    }

    function loadDraft(id) {
        const key = id || HOME_DRAFT;
        if (draftId === key) return;
        if (draftId) {
            saveDraft();
            flushDraft();
        } else if (input.value || attachments.length || replyTo) {
            drafts.set(key, { text: input.value, attachments: attachments.slice(), replyTo: replyTo ? { ...replyTo } : null });
        }
        draftId = key;
        const d = drafts.get(key) || { text: readStoredDraft(key), attachments: [] };
        input.value = d.text || "";
        attachments = Array.isArray(d.attachments) ? d.attachments.slice() : [];
        replyTo = d.replyTo && typeof d.replyTo === "object" ? d.replyTo : null;
        renderChips();
        grow();
        updateSendState();
    }

    function hasFileDrag(e) {
        return Array.from(e.dataTransfer?.types || []).includes("Files");
    }

    function canDropFiles() {
        return T.spaces?.space?.() === "chat" && !editing && !T.todosUI?.isOpen?.() && box.getClientRects().length > 0;
    }

    function resetDrag() {
        dragDepth = 0;
        dropOverlay?.classList.remove("in");
        box.classList.remove("dragover");
    }

    async function entryFiles(entry, out) {
        if (!entry) return;
        if (entry instanceof File) {
            out.push(entry);
            return;
        }
        if (entry.isFile) {
            const file = await new Promise((resolve) => entry.file(resolve, () => resolve(null)));
            if (file) out.push(file);
            return;
        }
        if (!entry.isDirectory) return;
        const reader = entry.createReader();
        for (;;) {
            const batch = await new Promise((resolve) => reader.readEntries(resolve, () => resolve([])));
            if (!batch.length) break;
            for (const child of batch) await entryFiles(child, out);
        }
    }

    async function filesFromDataTransfer(dataTransfer) {
        const items = Array.from(dataTransfer?.items || []);
        const roots = items
            .filter((item) => item.kind === "file")
            .map((item) => (item.webkitGetAsEntry ? item.webkitGetAsEntry() : item.getAsFile?.()));
        if (roots.length) {
            const out = [];
            for (const root of roots) await entryFiles(root, out);
            if (out.length) return out;
        }
        return Array.from(dataTransfer?.files || []);
    }

    function fileDropEvent(e, allowDrop) {
        if (T.spaces?.space?.() === "computer") return false;
        if (!hasFileDrag(e) && !(allowDrop && e.dataTransfer?.files?.length)) return false;
        e.preventDefault();
        return true;
    }

    function showDropTarget(active) {
        dropOverlay?.classList.toggle("in", active);
        box.classList.toggle("dragover", active);
    }

    function onDragEnter(e) {
        if (!fileDropEvent(e, false)) return;
        if (!canDropFiles()) return resetDrag();
        dragDepth += 1;
        showDropTarget(true);
    }

    function onDragOver(e) {
        if (!fileDropEvent(e, false)) return;
        if (!canDropFiles()) {
            if (e.dataTransfer) e.dataTransfer.dropEffect = "none";
            resetDrag();
            return;
        }
        if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
        showDropTarget(true);
    }

    function onDragLeave(e) {
        if (T.spaces?.space?.() === "computer" || !hasFileDrag(e)) return;
        dragDepth = Math.max(0, dragDepth - 1);
        if (e.relatedTarget === null || dragDepth === 0) resetDrag();
    }

    function onDrop(e) {
        if (!fileDropEvent(e, true)) return;
        const allowed = canDropFiles();
        const dataTransfer = e.dataTransfer;
        resetDrag();
        if (!allowed) {
            T.toast.show("info", t("dropChatOnly"));
            return;
        }
        void filesFromDataTransfer(dataTransfer).then((files) => {
            if (!files.length) return;
            addFiles(files);
            input.focus();
        });
    }

    function onPasteFiles(e) {
        if (T.spaces?.space?.() !== "chat" || editing || box.getClientRects().length === 0) return;
        const files = e.clipboardData?.files;
        if (!files?.length) return;
        const target = e.target;
        const editable = target?.closest?.("input, textarea, [contenteditable]");
        if (editable && target !== input) return;
        e.preventDefault();
        addFiles([...files]);
        input.focus();
    }

    function initFileDrop() {
        document.addEventListener("dragenter", onDragEnter);
        document.addEventListener("dragover", onDragOver);
        document.addEventListener("dragleave", onDragLeave);
        document.addEventListener("drop", onDrop);
        document.addEventListener("paste", onPasteFiles);
        window.addEventListener("blur", resetDrag);
        window.addEventListener("dragend", resetDrag);
    }

    function init() {
        input.addEventListener("input", () => {
            grow();
            updateSendState();
            if (!editing) saveDraft();
        });

        input.addEventListener("keydown", (e) => {
            e.stopPropagation();
            if (e.key === "Enter" && !e.shiftKey && !touchMq?.matches && !e.isComposing && e.keyCode !== 229) {
                e.preventDefault();
                send();
            }
        });

        let tapStart = null;
        input.addEventListener(
            "touchstart",
            (e) => {
                tapStart = e.touches.length === 1 ? { x: e.touches[0].clientX, y: e.touches[0].clientY } : null;
            },
            { passive: true },
        );
        input.addEventListener("touchend", (e) => {
            const touch = e.changedTouches[0];
            const tap = tapStart && touch && Math.hypot(touch.clientX - tapStart.x, touch.clientY - tapStart.y) < 10;
            tapStart = null;
            if (!tap || document.activeElement === input) return;
            e.preventDefault();
            input.focus({ preventScroll: true });
            input.setSelectionRange(input.value.length, input.value.length);
        });

        btnSend.addEventListener("pointerdown", (e) => e.preventDefault());
        btnSend.addEventListener("mousedown", (e) => e.preventDefault());
        btnSend.addEventListener("click", send);
        btnAttach.addEventListener("click", () => fileInput.click());
        btnHandoff.addEventListener("click", (e) => {
            e.stopPropagation();
            toggleHandMenu();
        });
        fileInput.addEventListener("change", () => {
            addFiles([...fileInput.files]);
            fileInput.value = "";
        });

        initFileDrop();

        state.on("current", (id) => {
            if (editing && editing.conversationId !== id) cancelEdit();
            if (T.todosUI?.isOpen?.()) {
                syncMode();
                return;
            }
            loadDraft(id);
            updateComposerChrome();
        });
        T.i18n.onChange(() => {
            updateComposerChrome();
        });

        new MutationObserver(() => {
            if (growPending && input.offsetParent !== null) {
                growPending = false;
                grow();
            }
        }).observe(document.body, { attributes: true, attributeFilter: ["class"] });

        window.addEventListener("pagehide", flushDraft);
        document.addEventListener("visibilitychange", () => {
            if (document.visibilityState === "hidden") flushDraft();
        });

        grow();
        updateSendState();
    }

    function setValue(v) {
        input.value = v;
        grow();
        updateSendState();
        input.focus();
        input.selectionStart = input.selectionEnd = input.value.length;
        saveDraft();
    }

    function reloadDraft() {
        if (!draftId) return;
        const key = draftId;
        draftId = null;
        loadDraft(key);
    }

    function startReply(reply) {
        if (!reply?.text || T.todosUI?.isOpen?.()) return;
        if (editing) cancelEdit();
        replyTo = {
            ...(reply.id ? { id: reply.id } : {}),
            role: reply.role === "assistant" ? "assistant" : "user",
            ...(reply.name ? { name: reply.name } : {}),
            ...(reply.speaker ? { speaker: reply.speaker } : {}),
            text: String(reply.text).replace(/\s+/g, " ").trim().slice(0, 500),
        };
        renderChips();
        input.focus();
    }

    function cancelReply() {
        if (!replyTo) return;
        const keyboardClosed = !document.body.classList.contains("kb-open");
        replyTo = null;
        renderChips();
        if (keyboardClosed && coarsePointer?.matches && document.activeElement === input) input.blur();
    }

    function focus() {
        if (box.offsetParent === null) return;
        input.focus({ preventScroll: true });
    }

    T.composer = { init, setValue, syncMode, startEdit, cancelEdit, endEdit, reloadDraft, startReply, cancelReply, focus };
})(window.Taby);
