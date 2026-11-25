/* tabyBot 웹 클라이언트: 컴포저.
   pill 컨테이너(자동성장), 파일 첨부(선택/드래그앤드롭/paste),
   업로드 칩 미리보기, Enter 전송 / Shift+Enter 줄바꿈(IME 조합 보호). */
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

    const MAX_UPLOAD_BYTES = 1024 * 1024 * 1024;

    // 모바일 구분은 화면 크기(≤860px)로 한다. ui/sidebar/와 동일 기준. 좁은 화면엔 Shift가 없으므로 Enter 전송 대신 기본 줄바꿈 유지
    const touchMq = window.matchMedia?.("(max-width: 860px)");

    // attachments: [{ id: string|null, name, mime, size, objUrl, uploading }]
    let attachments = [];
    let handoffTo = null;
    let handMenu = null;
    let dragDepth = 0;
    let draftId = null;
    // 대기 중인 메시지를 컴포저에서 고치는 중이면 { conversationId, id }.
    let editing = null;
    let editingHasAttachments = false;
    const drafts = new Map(); // uuid → { text, attachments }
    const HOME_DRAFT = "__home__";

    /* ── 자동성장 ───────────────────────────────────────────── */
    // 설정/할일/컴퓨터 라우트가 컴포저를 display:none으로 가리면 scrollHeight가
    // 0으로 붕괴한다. 숨겨진 채 grow()가 돌면 height가 0으로 저장돼 돌아왔을 때
    // 입력창이 패딩 두께의 선처럼 찌그러지므로, 보일 때까지 미뤄둔다.
    let growPending = false;
    function grow() {
        if (input.offsetParent === null) {
            growPending = true;
            return;
        }
        input.style.height = "auto";
        input.style.height = `${Math.min(input.scrollHeight, 200)}px`;
        box.classList.toggle("multiline", input.scrollHeight > 40 || attachments.length > 0 || !!handoffTo);
    }

    function updateSendState() {
        const uploading = attachments.some((a) => a.uploading);
        // 수정 중에는 본문을 비워도 기존 첨부만으로 저장할 수 있다.
        const hasText = !!input.value.trim() || (editing && editingHasAttachments);
        btnSend.disabled = uploading || (!hasText && !attachments.length);
    }

    // 할 일 모드와 대기 메시지 수정 모드에 맞춰 첨부 버튼과 입력 안내를 바꾼다.
    function updateComposerChrome() {
        const todo = T.todosUI?.isOpen?.();
        btnAttach.classList.toggle("hidden", !!todo || !!editing);
        input.placeholder = editing ? t("editMessagePlaceholder") : todo ? t("todosQuickAdd") : t("sendPlaceholder");
    }

    /* ── 첨부 칩 ────────────────────────────────────────────── */

    function renderChips() {
        chipsEl.textContent = "";
        const hand = handoffTo && T.todosUI?.isOpen?.() ? handoffTo : null;
        chipsEl.classList.toggle("hidden", !attachments.length && !hand && !editing);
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
                try {
                    window.open(a.objUrl, "_blank");
                } catch {
                    // 팝업이 막혀도 동작에는 영향이 없다
                }
            });
            if (preview.tagName === "IMG") preview.src = a.objUrl;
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

    /* ── 전송 / 정지 ────────────────────────────────────────── */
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

    /* ── 할 일 @ 핸드오프 선택 ────────────────────────────── */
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

    // 대기 중인 메시지를 컴포저로 가져온다. 이 시점에 원본은 이미 서버에서 취소된 상태다.
    // 저장하면 새 메시지로 다시 보내지고, X로 닫으면 입력한 글은 그대로 남는다.
    function startEdit({ conversationId, id, text, attachments: files }) {
        if (!conversationId || !id) return;
        // 같은 메시지를 다시 눌렀으면 쓰던 글을 유지한 채 포커스만 준다.
        if (editing?.id === id) {
            input.focus();
            return;
        }
        // 지금 쓰던 글은 초안으로 남긴다.
        saveDraft();
        editing = { conversationId, id };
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
        // 원본은 이미 취소됐다. 쓰던 글은 지우지 않고 새 메시지로 보낼 수 있게 둔다.
        renderChips();
        grow();
        updateSendState();
        updateComposerChrome();
        input.focus();
    }

    // 수정 모드를 끝낸다. keepText=false면 입력창을 비워 다음 메시지를 바로 쓰게 한다.
    function endEdit({ keepText }) {
        editing = null;
        editingHasAttachments = false;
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
        // 수정은 취소한 메시지를 새 메시지로 다시 보내는 것이다. 취소된 원본과는 별개 id가 된다.
        const ok = await sendChat();
        // 기다리는 사이에 다른 대화로 갔거나 수정 모드가 끝났으면 지금 입력창을 건드리지 않는다.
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

        // 즉시 비우고(스냅 반응), 실패 시 복원
        input.value = "";
        const sent = attachments;
        attachments = [];
        renderChips();
        grow();

        const ok = await T.chat.submitMessage({ text, attachments: readyAtts });
        if (!ok) {
            restore(text, sent);
        } else {
            for (const a of sent) {
                try {
                    URL.revokeObjectURL(a.objUrl);
                } catch {
                    // 이미 해제된 URL이면 무시한다
                }
            }
            if (state.state.currentId) drafts.delete(state.state.currentId);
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

    function restore(text, atts) {
        input.value = text;
        // 업로드가 완료된 것만 되돌린다
        attachments = atts.filter((a) => a.id);
        renderChips();
        grow();
        input.focus();
        saveDraft();
    }

    function saveDraft() {
        if (!draftId) return;
        drafts.set(draftId, { text: input.value, attachments: attachments.slice() });
    }

    function loadDraft(id) {
        const key = id || HOME_DRAFT;
        if (draftId === key) return;
        if (draftId) saveDraft();
        else if (input.value || attachments.length) {
            drafts.set(key, { text: input.value, attachments: attachments.slice() });
        }
        draftId = key;
        const d = drafts.get(key) || { text: "", attachments: [] };
        input.value = d.text || "";
        attachments = Array.isArray(d.attachments) ? d.attachments.slice() : [];
        renderChips();
        grow();
        updateSendState();
    }

    /* ── 바인딩 ─────────────────────────────────────────────── */
    function init() {
        input.addEventListener("input", () => {
            grow();
            updateSendState();
        });

        input.addEventListener("keydown", (e) => {
            e.stopPropagation();
            // IME 조합(한/일 입력) 중 Enter는 전송하지 않는다
            if (e.key === "Enter" && !e.shiftKey && !touchMq?.matches && !e.isComposing && e.keyCode !== 229) {
                e.preventDefault();
                send();
            }
        });

        // 입력창을 눌러 키보드를 열 때 iOS는 입력창을 보이게 하려고 페이지 전체를 위로 밀고, 앱이 높이를
        // 맞추면서 다시 내려와 화면이 두 번 움직인다. 입력 바는 키보드를 따라 올라가므로(app.js) 밀 필요가 없다.
        // 기본 동작 대신 스크롤 없이 포커스를 준다. 이미 포커스가 있으면 커서 옮기기 등 기본 동작을 그대로 둔다.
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
            // 기본 동작을 막아 누른 자리에 커서가 놓이지 않으므로 이어 쓰기 좋게 끝에 둔다
            input.setSelectionRange(input.value.length, input.value.length);
        });

        // 누르는 순간 입력창에서 포커스가 빠지면 휴대폰 키보드가 닫힌다. 포커스를 입력창에 그대로 둔다.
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

        // 드래그앤드롭
        for (const ev of ["dragenter", "dragover", "dragleave", "drop"]) {
            box.addEventListener(ev, (e) => {
                e.preventDefault();
                if (ev === "dragenter") {
                    dragDepth++;
                    box.classList.add("dragover");
                    return;
                }
                if (ev === "dragover") {
                    box.classList.add("dragover");
                    return;
                }
                if (ev === "dragleave") {
                    dragDepth = Math.max(0, dragDepth - 1);
                } else if (ev === "drop") {
                    dragDepth = 0;
                    if (e.dataTransfer?.files?.length) addFiles([...e.dataTransfer.files]);
                }
                if (!dragDepth) box.classList.remove("dragover");
            });
        }

        // 붙여넣기 파일
        input.addEventListener("paste", (e) => {
            const files = e.clipboardData?.files;
            if (files?.length) {
                e.preventDefault();
                addFiles([...files]);
            }
        });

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

        // 다른 라우트가 컴포저를 가렸다가 놓는 순간 미뤄둔 높이 재측정을 수행한다.
        new MutationObserver(() => {
            if (growPending && input.offsetParent !== null) {
                growPending = false;
                grow();
            }
        }).observe(document.body, { attributes: true, attributeFilter: ["class"] });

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

    T.composer = { init, setValue, syncMode, startEdit, cancelEdit, endEdit };
})(window.Taby);
