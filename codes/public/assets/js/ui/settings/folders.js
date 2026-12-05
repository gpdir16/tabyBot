/* tabyBot 웹 클라이언트: 설정 > 폴더 탭과 폴더 편집 창. */
((T) => {
    "use strict";

    T.settingsCtx ??= {};
    const C = T.settingsCtx;
    const { state } = T;
    const t = (k, v) => T.i18n.t(k, v);

    /* 폴더 탭: 만들기, 이름 변경, 순서, 삭제, 소속 에이전트 지정을 담당한다. */
    function folderList() {
        return state.state.folders || [];
    }

    function folderMembers(folderId) {
        return state.chats().filter((c) => (c.folder || "") === folderId);
    }

    function applyFolderResult(r) {
        state.applyAgents(r);
    }

    function setChatFolder(chat, folder) {
        return chat.isGroup ? T.api.updateGroup(chat.uuid, { folder }) : T.api.updateAgent(chat.id, { folder });
    }

    async function deleteFolder(f) {
        if (!(await C.confirmDelete(f.name))) return;
        try {
            applyFolderResult(await T.api.deleteFolder(f.id));
        } catch (err) {
            T.toast.show("error", T.api.errorText(err, t("saveFailed")));
        }
    }

    function reorder(from, to) {
        const ids = folderList().map((x) => x.id);
        if (to < 0 || to >= ids.length || to === from) return;
        ids.splice(to, 0, ids.splice(from, 1)[0]);
        T.api
            .orderFolders(ids)
            .then(applyFolderResult)
            .catch((err) => {
                T.toast.show("error", T.api.errorText(err, t("saveFailed")));
                T.windows.refresh((w) => w.kind === "s.folders", { force: true });
            });
    }

    function startDrag(e, row) {
        if (e.button) return;
        e.preventDefault();
        e.stopPropagation();
        const handle = e.currentTarget;
        const rows = [...row.parentElement.querySelectorAll(".folder-row")];
        const from = rows.indexOf(row);
        const rects = rows.map((r) => r.getBoundingClientRect());
        const step = rects[from].height;
        const minY = rects[0].top - rects[from].top;
        const maxY = rects[rects.length - 1].bottom - rects[from].bottom;
        let to = from;
        handle.setPointerCapture(e.pointerId);
        row.classList.add("dragging");
        const move = (ev) => {
            const dy = Math.max(minY, Math.min(maxY, ev.clientY - e.clientY));
            const top = rects[from].top + dy;
            to = from;
            rows.forEach((r, i) => {
                if (i === from) return;
                const center = rects[i].top + rects[i].height / 2;
                const shift = i > from && top + step > center ? -step : i < from && top < center ? step : 0;
                if (shift) to += shift < 0 ? 1 : -1;
                r.style.transform = shift ? `translateY(${shift}px)` : "";
            });
            row.style.transform = `translateY(${dy}px)`;
        };
        const end = (ev) => {
            handle.removeEventListener("pointermove", move);
            handle.removeEventListener("pointerup", end);
            handle.removeEventListener("pointercancel", end);
            row.classList.remove("dragging");
            for (const r of rows) r.style.transform = "";
            if (ev.type === "pointercancel" || to === from) return;
            if (to > from) rows[to].after(row);
            else rows[to].before(row);
            reorder(from, to);
        };
        handle.addEventListener("pointermove", move);
        handle.addEventListener("pointerup", end);
        handle.addEventListener("pointercancel", end);
    }

    function folderRow(f, idx, total, win) {
        const members = folderMembers(f.id);
        const grip = total > 1 ? T.h("span", { class: "drag-handle", "aria-hidden": "true" }, [T.icon("grip")]) : null;
        const row = C.itemRow({
            name: f.name,
            sub: members.length ? members.map((a) => a.name).join(", ") : t("folderNoAgents"),
            trailing: grip,
            onclick: () => win.open(`s.folder:${f.id}`),
            menu: () =>
                [
                    idx > 0 ? { label: t("folderMoveUp"), onSelect: () => reorder(idx, idx - 1) } : null,
                    idx < total - 1 ? { label: t("folderMoveDown"), onSelect: () => reorder(idx, idx + 1) } : null,
                    { label: t("delete"), danger: true, defer: true, onSelect: () => deleteFolder(f) },
                ].filter(Boolean),
        });
        row.classList.add("folder-row");
        if (grip) {
            grip.addEventListener("pointerdown", (e) => startDrag(e, row));
            grip.addEventListener("click", (e) => e.stopPropagation());
        }
        return row;
    }

    T.windows.define("s.folder", (arg) => {
        if (!arg) return null;
        const isNew = arg === "new" || arg.startsWith("new.");
        const chatUuid = arg.startsWith("new.") ? arg.slice(4) : null;
        const find = () => folderList().find((f) => f.id === arg) || null;
        return {
            title: () => (isNew ? t("folderNew") : find()?.name || t("folders")),
            on: ["folders", "bots"],
            gone: () => !isNew && !find(),
            build(body, win) {
                const sec = T.h("div", { class: "set-section" });
                body.append(sec);
                const folder = isNew ? null : find();
                if (!isNew && !folder) return;
                sec.append(folderForm(win, folder, chatUuid));
            },
        };
    });

    function folderForm(win, folder, chatUuid) {
        const isNew = !folder;
        const form = T.h("div", { class: "agent-editor" });

        const nameInput = T.h("input", {
            class: "input",
            type: "text",
            value: folder?.name || "",
            placeholder: t("folderNamePh"),
            maxlength: "32",
            "aria-label": t("folderName"),
        });
        nameInput.addEventListener("keydown", (e) => {
            e.stopPropagation();
            if (e.key === "Enter" && !e.isComposing) saveBtn.click();
        });
        form.append(C.fieldOf(t("folderName"), nameInput));

        const names = new Map(folderList().map((f) => [f.id, f.name]));
        const picks = new Map();
        const list = T.h("div", { class: "folder-agents" });
        for (const c of state.chats()) {
            const inThis = !isNew && (c.folder || "") === folder.id;
            const other = !inThis && c.folder && names.has(c.folder) ? names.get(c.folder) : "";
            const box = T.h("input", { type: "checkbox", "aria-label": c.name });
            box.checked = inThis || (isNew && chatUuid === c.uuid);
            picks.set(c.uuid, { chat: c, box, was: inThis });
            list.append(
                T.h("label", { class: "folder-agent" }, [
                    T.chatAvatar(c),
                    T.h("span", { class: "folder-agent-meta" }, [
                        T.h("span", { class: "folder-agent-name", text: c.name || "?" }),
                        other ? T.h("span", { class: "ext-sub", text: t("folderAgentIn", { name: other }) }) : null,
                    ]),
                    box,
                    T.h("span", { class: "folder-check", "aria-hidden": "true" }, [T.icon("check", "icon-sm")]),
                ]),
            );
        }
        form.append(C.fieldOf(t("folderAgents"), list, t("folderAgentsDesc")));

        const saveBtn = C.headAction(t("save"), async () => {
            const name = nameInput.value.trim();
            if (!name) {
                nameInput.focus();
                return;
            }
            let last = null;
            try {
                let id = folder?.id;
                if (isNew) {
                    last = await T.api.createFolder({ name });
                    id = last?.folder?.id;
                } else if (name !== folder.name) {
                    last = await T.api.updateFolder(id, { name });
                }
                if (id) {
                    for (const { chat, box, was } of picks.values()) {
                        if (box.checked === was) continue;
                        last = await setChatFolder(chat, box.checked ? id : "");
                    }
                }
                if (last) applyFolderResult(last);
                void win.close({ force: true });
            } catch (err) {
                if (last) applyFolderResult(last);
                T.toast.show("error", T.api.errorText(err, t("saveFailed")));
            }
        });
        if (!isNew) form.append(C.actionRow(t("delete"), () => deleteFolder(folder), { danger: true, own: true }));
        C.trackForm(form);
        if (isNew && !T.windows.isMobile()) requestAnimationFrame(() => nameInput.focus({ preventScroll: true }));
        return form;
    }

    function buildFolders(body, win) {
        const s = state.state.settings || {};
        const sec = T.h("div", { class: "set-section" });
        sec.append(T.h("div", { class: "set-desc", text: t("foldersDesc") }));
        const folders = folderList();
        if (!folders.length) sec.append(T.h("div", { class: "set-desc", text: t("foldersEmpty") }));
        else {
            folders.forEach((f, i) => {
                sec.append(folderRow(f, i, folders.length, win));
            });
        }
        sec.append(C.actionRow(t("folderNew"), () => win.open("s.folder:new"), { icon: "plus" }));
        sec.append(T.h("hr", { class: "divider" }));
        sec.append(
            T.h("div", { class: "set-row" }, [
                T.h("div", { class: "set-label", text: t("foldersInList") }),
                C.switchEl(s.foldersInList, (v) => C.put({ foldersInList: v }), t("foldersInList")),
            ]),
            T.h("div", { class: "set-desc", text: t("foldersInListDesc") }),
        );
        if (!s.foldersInList) {
            sec.append(
                T.h("hr", { class: "divider" }),
                T.h("div", { class: "set-row" }, [
                    T.h("div", { class: "set-label", text: t("allTabExcludesFoldered") }),
                    C.switchEl(s.allTabExcludesFoldered, (v) => C.put({ allTabExcludesFoldered: v }), t("allTabExcludesFoldered")),
                ]),
                T.h("div", { class: "set-desc", text: t("allTabExcludesFolderedDesc") }),
            );
        }
        body.append(sec);
    }

    C.folderList = folderList;
    C.defineTab("folders", { on: ["settings", "folders", "bots"], build: buildFolders });
})(window.Taby);
