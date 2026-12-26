((T) => {
    "use strict";

    T.settingsCtx ??= {};
    const C = T.settingsCtx;
    const t = (k, v) => T.i18n.t(k, v);

    function confirmDelete(name) {
        return T.confirm({
            title: t("confirmDeleteTitle", { name }),
            text: t("confirmDeleteText"),
            confirmLabel: t("delete"),
            danger: true,
        });
    }

    function switchEl(checked, onChange, label) {
        const input = T.h("input", { type: "checkbox", "aria-label": label || "" });
        input.checked = !!checked;
        input.addEventListener("change", () => onChange(input.checked));
        return T.h("label", { class: "switch" }, [input, T.h("span", { class: "tr" }), T.h("span", { class: "kn" })]);
    }

    function settingSelect(options, current, onPick, label) {
        const select = T.h("select", { "aria-label": label || "" });
        for (const o of options) {
            const option = T.h("option", { value: o.value, text: o.label });
            option.selected = o.value === current;
            select.append(option);
        }
        select.addEventListener("change", () => onPick(select.value));
        return T.h("div", { class: "select-wrap" }, [select, T.icon("chevron")]);
    }

    function fieldLabel(text) {
        return T.h("div", { class: "field-label", text });
    }

    function accountField(labelText, ...kids) {
        return T.h("div", { class: "field" }, [fieldLabel(labelText), ...kids]);
    }

    function accountInput(type, label, autocomplete) {
        const el = T.h("input", { class: "input", type, "aria-label": label, autocomplete, spellcheck: "false" });
        el.addEventListener("keydown", (e) => e.stopPropagation());
        return el;
    }

    function secretInput({ value = "", placeholder = "", aria = "", onInput, onCommit, onEnter }) {
        const input = T.h("input", {
            class: "input secret-masked",
            type: "text",
            value,
            placeholder,
            "aria-label": aria,
            name: "secret-value",
            autocomplete: "off",
            autocapitalize: "off",
            autocorrect: "off",
            spellcheck: "false",
            "data-lpignore": "true",
            "data-1p-ignore": "true",
            "data-bwignore": "true",
            "data-protonpass-ignore": "true",
            "data-form-type": "other",
        });
        const eye = T.h(
            "button",
            {
                class: "btn-icon",
                "aria-label": t("showApiKey"),
                "aria-pressed": "false",
                onclick() {
                    const show = input.classList.contains("secret-masked");
                    input.classList.toggle("secret-masked", !show);
                    eye.setAttribute("aria-label", t(show ? "hideApiKey" : "showApiKey"));
                    eye.setAttribute("aria-pressed", String(show));
                    eye.replaceChildren(T.icon(show ? "eye-off" : "eye"));
                },
            },
            [T.icon("eye")],
        );
        input.addEventListener("input", () => onInput?.(input.value));
        input.addEventListener("keydown", (e) => {
            e.stopPropagation();
            if (e.key !== "Enter" || e.isComposing) return;
            if (onEnter) {
                e.preventDefault();
                onEnter(input.value);
            } else input.blur();
        });
        if (onCommit) input.addEventListener("blur", () => onCommit(input.value));
        return T.h("div", { class: "key-row" }, [input, eye]);
    }

    function labeledRow(label, control) {
        return T.h("div", { class: "set-row" }, [T.h("div", { class: "set-label", text: label }), T.h("div", { class: "set-control" }, [control])]);
    }

    function presetOptions(presets, currentValue, currentLabel) {
        const opts = presets.slice();
        if (currentValue !== undefined && currentValue !== "" && !opts.some((o) => o.value === currentValue)) {
            opts.push({ value: currentValue, label: currentLabel });
        }
        return opts;
    }

    function valueRow(label, value) {
        return T.h("div", { class: "set-row" }, [T.h("span", { class: "set-label", text: label }), T.h("span", { class: "nav-val", text: value })]);
    }

    function navRow(label, value, onclick) {
        return T.h("button", { type: "button", class: "set-row nav-row", onclick }, [
            T.h("span", { class: "set-label", text: label }),
            T.h("span", { class: "nav-val", text: value || "" }),
            T.icon("chevron", "nav-chev"),
        ]);
    }

    function itemRow({ name, badge, badgeClass, sub, subMono, trailing, onclick, menu }) {
        const row = T.h("button", { type: "button", class: "ext-row nav-row", onclick }, [
            T.h("span", { class: "ext-main" }, [
                T.h("span", { class: "ext-name" }, [
                    T.h("span", { class: "ext-nm", text: name }),
                    badge ? T.h("span", { class: `ext-badge${badgeClass ? ` ${badgeClass}` : ""}`, text: badge }) : null,
                ]),
                sub ? T.h("span", { class: `ext-sub${subMono ? " mono" : ""}`, text: sub }) : null,
            ]),
            trailing || null,
            T.icon("chevron", "nav-chev"),
        ]);
        if (menu) T.ctxmenu.attach(row, menu);
        return row;
    }

    function actionRow(label, onclick, { danger = false, icon = null, own = false, href = null } = {}) {
        const cls = `set-row act-row${danger ? " danger" : ""}${own && !icon ? " center" : ""}`;
        const kids = [icon ? T.icon(icon) : null, T.h("span", { class: "act-label", text: label })];
        const row = href
            ? T.h("a", { class: cls, href, target: "_blank", rel: "noopener noreferrer" }, kids)
            : T.h("button", { type: "button", class: cls, onclick }, kids);
        if (!own) return row;
        const group = T.h("div", { class: "set-group act-group" }, [row]);
        group.row = row;
        return group;
    }

    function headAction(label, run) {
        const btn = T.h("button", {
            type: "button",
            class: "sp-action",
            text: label,
            async onclick() {
                if (btn.busy) return;
                btn.busy = true;
                btn.disabled = true;
                try {
                    await run();
                } finally {
                    btn.busy = false;
                    btn.sync?.();
                }
            },
        });
        T.windows.slot.action = btn;
        return btn;
    }

    function trackForm(root, extra) {
        const read = () =>
            JSON.stringify([
                [...root.querySelectorAll("input, textarea, select")].map((el) => (el.type === "checkbox" ? el.checked : el.value)),
                extra ? extra() : null,
            ]);
        const initial = read();
        const changed = () => read() !== initial;
        T.windows.slot.dirty = changed;
        return changed;
    }

    function fieldOf(label, control, desc) {
        return T.h("div", { class: "field" }, [fieldLabel(label), control, desc ? T.h("div", { class: "set-desc", text: desc }) : null]);
    }

    function editorSelect(options, current, aria) {
        const sel = T.h("select", { "aria-label": aria });
        for (const o of options) {
            const opt = T.h("option", { value: o.value, text: o.label });
            if (o.value === current) opt.selected = true;
            sel.append(opt);
        }
        sel.addEventListener("keydown", (e) => e.stopPropagation());
        return sel;
    }

    function selectWrap(sel) {
        return T.h("div", { class: "select-wrap" }, [sel, T.icon("chevron")]);
    }

    const AVATAR_PX = 256;

    async function squareAvatar(file) {
        const url = URL.createObjectURL(file);
        try {
            const img = new Image();
            img.src = url;
            await img.decode();
            const side = Math.min(img.naturalWidth, img.naturalHeight);
            if (!side) throw new Error("empty_image");
            const out = Math.min(AVATAR_PX, side);
            const canvas = T.h("canvas", { width: String(out), height: String(out) });
            const ctx = canvas.getContext("2d");
            ctx.imageSmoothingQuality = "high";
            ctx.drawImage(img, (img.naturalWidth - side) / 2, (img.naturalHeight - side) / 2, side, side, 0, 0, out, out);
            return await new Promise((resolve, reject) => {
                canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("encode_failed"))), "image/png");
            });
        } finally {
            URL.revokeObjectURL(url);
        }
    }

    function avatarPicker(who, onOpen) {
        const fallback = { ...(who || {}), avatar: "" };
        let pending = null;
        let removed = false;
        let picks = 0;
        const urls = new Set();
        const preview = T.h("span", { class: "avatar-preview-slot" });
        const row = T.h("button", { type: "button", class: "set-row nav-row avatar-row", onclick: () => onOpen() }, [
            T.h("span", { class: "set-label", text: t("agentPhoto") }),
            preview,
            T.icon("chevron", "nav-chev"),
        ]);

        const face = (cls) => {
            if (!pending) return T.chatAvatar(removed ? fallback : who || fallback, cls);
            const url = URL.createObjectURL(pending);
            urls.add(url);
            return T.h("span", { class: `${cls} has-img` }, [T.h("img", { class: "avatar-img", src: url, alt: "" })]);
        };
        const changed = () => {
            for (const url of urls) URL.revokeObjectURL(url);
            urls.clear();
            preview.replaceChildren(face("bot-avatar avatar-preview"));
            row.dispatchEvent(new Event("change", { bubbles: true }));
        };
        preview.append(face("bot-avatar avatar-preview"));
        loadPresets().catch(() => {
            // 못 받으면 사진 화면을 열 때 다시 받는다
        });

        return {
            row,
            face,
            hasPhoto: () => Boolean(pending) || (!removed && Boolean(who?.avatar)),
            pick(blob) {
                pending = blob;
                removed = false;
                picks += 1;
                changed();
            },
            remove() {
                pending = null;
                removed = Boolean(who?.avatar);
                changed();
            },
            value: () => (pending ? `new:${picks}` : removed ? "removed" : ""),
            commit(key) {
                if (!key) return Promise.resolve(null);
                if (pending) return T.api.setAvatar(key, pending);
                if (removed) return T.api.removeAvatar(key);
                return Promise.resolve(null);
            },
        };
    }

    function avatarScreen(body, picker, done) {
        const p = picker();
        if (!p) return;
        const file = T.h("input", { type: "file", accept: "image/*", hidden: true, "aria-hidden": "true", tabindex: "-1" });
        file.addEventListener("cancel", () => file.remove());
        let using = false;
        const use = async (image) => {
            if (using) return;
            using = true;
            let blob;
            try {
                blob = await squareAvatar(await image());
            } catch {
                using = false;
                if (body.isConnected) T.toast.show("error", t("avatarInvalid"));
                return;
            }
            if (!body.isConnected) return;
            picker()?.pick(blob);
            done();
        };
        file.addEventListener("change", () => {
            file.remove();
            const picked = file.files?.[0];
            file.value = "";
            if (picked) void use(() => picked);
        });

        const sec = T.h("div", { class: "set-section" });
        sec.append(T.h("div", { class: "avatar-hero" }, [p.face("bot-avatar avatar-big")]));
        sec.append(
            C.actionRow(t("avatarChoose"), () => {
                document.body.append(file);
                file.click();
            }),
        );
        if (p.hasPhoto()) {
            sec.append(
                C.actionRow(
                    t("avatarRemove"),
                    () => {
                        picker()?.remove();
                        done();
                    },
                    { danger: true },
                ),
            );
        }
        sec.append(...presetRows(use));
        body.append(sec);
    }

    let presetList = null;

    function loadPresets() {
        if (presetList) return presetList;
        presetList = T.api.avatarPresets().then(
            (r) => {
                for (const p of r?.presets || []) new Image().src = p.href;
                return r;
            },
            (err) => {
                presetList = null;
                throw err;
            },
        );
        return presetList;
    }
    function presetRows(use) {
        const list = T.h("div", { class: "set-group", hidden: true });
        const label = C.fieldLabel(t("avatarPresets"));
        const desc = T.h("div", { class: "set-desc", text: t("avatarPresetsDesc"), hidden: true });
        label.hidden = true;
        loadPresets()
            .then(({ presets = [] }) => {
                list.replaceChildren(
                    ...presets.map((p) => {
                        const row = itemRow({
                            name: p.name,
                            onclick: () =>
                                use(async () => {
                                    const url = await T.api.mediaUrl(p.href);
                                    if (!url) throw new Error("http_404");
                                    const res = await fetch(url);
                                    if (!res.ok) throw new Error(`http_${res.status}`);
                                    return res.blob();
                                }),
                        });
                        row.classList.add("ci-agent-row");
                        const img = T.h("img", { class: "avatar-img", alt: "" });
                        if (T.transport?.isActive()) {
                            void T.api.mediaUrl(p.href).then((url) => {
                                if (url) img.src = url;
                            });
                        } else img.src = p.href;
                        row.prepend(T.h("span", { class: "bot-avatar has-img" }, [img]));
                        return row;
                    }),
                );
                label.hidden = desc.hidden = list.hidden = !presets.length;
            })
            .catch(() => {
                // 목록을 못 받으면 미리 준비한 사진 칸만 감춘 채 둔다(직접 고르기는 그대로 된다)
            });
        return [label, desc, list];
    }

    T.windows.define("photo", (parentId) => {
        if (!parentId) return null;
        const parent = () => T.windows.get(parentId);
        return {
            title: () => t("agentPhoto"),
            gone: () => !parent(),
            build(body, win) {
                avatarScreen(
                    body,
                    () => parent()?.photoPicker,
                    () => void win.close({ force: true }),
                );
            },
        };
    });

    C.confirmDelete = confirmDelete;
    C.switchEl = switchEl;
    C.settingSelect = settingSelect;
    C.fieldLabel = fieldLabel;
    C.accountField = accountField;
    C.accountInput = accountInput;
    C.secretInput = secretInput;
    C.labeledRow = labeledRow;
    C.presetOptions = presetOptions;
    C.valueRow = valueRow;
    C.navRow = navRow;
    C.itemRow = itemRow;
    C.actionRow = actionRow;
    C.headAction = headAction;
    C.trackForm = trackForm;
    C.fieldOf = fieldOf;
    C.editorSelect = editorSelect;
    C.selectWrap = selectWrap;
    C.avatarPicker = avatarPicker;
})(window.Taby);
