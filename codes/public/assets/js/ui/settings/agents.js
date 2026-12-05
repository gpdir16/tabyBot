/* tabyBot 웹 클라이언트: 설정 > 에이전트 편집 창("s.agent:<id>", 새 에이전트는 "s.agent:new"). */
((T) => {
    "use strict";

    T.settingsCtx ??= {};
    const C = T.settingsCtx;
    const { state } = T;
    const t = (k, v) => T.i18n.t(k, v);

    function agentById(id) {
        return C.agentList().find((a) => a.id === id) || null;
    }

    T.windows.define("s.agent", (arg) => {
        if (!arg) return null;
        const id = arg === "new" ? null : arg;
        return {
            title: () => (id == null ? t("addAgent") : agentById(id)?.name || t("agents")),
            on: ["bots", "settings"],
            gone: () => id != null && !agentById(id),
            build(body, win) {
                const agent = id == null ? null : agentById(id);
                if (id != null && !agent) return;
                const editor = agentEditor(
                    agent,
                    {
                        saveLabel: agent ? t("save") : t("create"),
                        onSaved(saved) {
                            if (!agent && saved?.uuid) {
                                void win.close({ force: true, instant: true });
                                T.util.pushUrl(`/a/${encodeURIComponent(saved.uuid)}`);
                                T.app?.renderRoute();
                                return;
                            }
                            win.rebuild();
                        },
                        onDeleted: () => void win.close({ force: true }),
                    },
                    win,
                );
                body.append(editor);
            },
        };
    });

    const SAVE_ERROR_KEYS = {
        name_required: "nameRequired",
        name_too_long: "nameTooLong",
        persona_too_long: "personaTooLong",
        model_too_long: "modelTooLong",
        invalid_thinking_level: "invalidThinkingLevel",
        invalid_color: "invalidColor",
        invalid_model_preset: "invalidModelPreset",
        too_many: "lastBotTooltip",
        persona_details_too_long: "personaDetailsTooLong",
        invalid_verification_mode: "invalidVerificationMode",
    };

    const DEFAULT_PALETTE = ["#0a84ff", "#5e5ce6", "#bf5af2", "#ff375f", "#ff9f0a", "#32d74b", "#64d2ff"];
    const VERIFICATION_LABELS = { off: "verificationOff", work: "verificationWork", always: "verificationAlways" };

    const LEGACY = "__legacy__";

    function buildPresetPicker(agent) {
        const def = C.defaultModelPreset();
        const options = [
            { value: "", label: t("agentInherit") + (def ? ` (${C.modelPresetName(def)})` : "") },
            ...C.modelPresets().map((p) => ({ value: p.uid, label: C.modelPresetName(p) })),
        ];
        let current = agent?.modelPreset && C.modelPresetByUid(agent.modelPreset) ? agent.modelPreset : "";
        const legacy = !current && (agent?.model || agent?.thinkingLevel);
        if (legacy) {
            options.push({ value: LEGACY, label: t("agentLegacyModel", { model: agent.model || agent.thinkingLevel }) });
            current = LEGACY;
        }
        const select = C.editorSelect(options, current, t("modelPreset"));
        return {
            rows: [C.labeledRow(t("modelPreset"), C.selectWrap(select)), T.h("div", { class: "set-desc", text: t("agentPresetDesc") })],
            values: () => (select.value === LEGACY ? {} : { modelPreset: select.value, model: "", thinkingLevel: "" }),
        };
    }

    function buildColorPicker(agent, settings) {
        let choice = agent?.colorChoice || "";
        const palette = Array.isArray(settings.agentColors) && settings.agentColors.length ? settings.agentColors : DEFAULT_PALETTE;
        const swatches = T.h("div", { class: "agent-colors" });
        const sync = () => {
            for (const el of swatches.querySelectorAll(".color-swatch")) {
                const on = (el.dataset.color || "") === choice;
                el.classList.toggle("selected", on);
                el.setAttribute("aria-pressed", String(on));
            }
        };
        const swatch = (color, attrs) =>
            T.h("button", {
                type: "button",
                dataset: { color },
                "aria-pressed": "false",
                onclick() {
                    choice = color;
                    sync();
                },
                ...attrs,
            });
        swatches.append(swatch("", { class: "color-swatch auto", text: t("agentColorAuto") }));
        for (const color of palette) swatches.append(swatch(color, { class: "color-swatch", style: `background:${color}`, "aria-label": color }));
        sync();
        return { row: C.labeledRow(t("agentColor"), swatches), value: () => choice };
    }

    function buildAdvancedPicker(agent, openScreen) {
        let persona = agent ? agent.persona || "" : "";
        let verificationMode = agent?.verificationMode || "";
        let revision = 0;
        const row = C.navRow(t("advanced"), "", () => openScreen());
        const touch = () => {
            revision += 1;
            row.dispatchEvent(new Event("change", { bubbles: true }));
        };
        return {
            row,
            revision: () => revision,
            persona: () => persona,
            verificationMode: () => verificationMode,
            setPersona(next) {
                persona = String(next ?? "");
                touch();
            },
            setVerificationMode(next) {
                verificationMode = ["off", "work", "always"].includes(next) ? next : "";
                touch();
            },
            values: () => ({ persona, verificationMode }),
        };
    }

    function buildAdvancedScreen(body, pickerOf) {
        const picker = pickerOf();
        if (!picker) return;
        const persona = T.h("textarea", {
            class: "textarea working-style",
            placeholder: t("workingStylePlaceholder"),
            "aria-label": t("workingStyle"),
            rows: 8,
        });
        persona.value = picker.persona();
        persona.addEventListener("keydown", (e) => e.stopPropagation());
        persona.addEventListener("input", () => pickerOf()?.setPersona(persona.value));

        const modes = state.state.settings?.verificationModes || ["off", "work", "always"];
        const verifySelect = C.editorSelect(
            [{ value: "", label: t("verificationInherit") }, ...modes.map((mode) => ({ value: mode, label: t(VERIFICATION_LABELS[mode]) }))],
            picker.verificationMode(),
            t("verification"),
        );
        verifySelect.addEventListener("change", () => pickerOf()?.setVerificationMode(verifySelect.value));

        const section = T.h("div", { class: "set-section" });
        section.append(C.fieldOf(t("workingStyle"), persona, t("workingStyleDesc")));
        section.append(C.fieldOf(t("verification"), C.selectWrap(verifySelect), t("verificationAgentDesc")));
        body.append(section);
    }

    function buildPersonaPicker(agent, openScreen) {
        let mode = agent?.personaMode === "roleplay" ? "roleplay" : "default";
        let details = agent?.personaDetails || "";
        let revision = 0;

        const row = C.navRow(t("personaMode"), "", () => openScreen());
        const value = row.querySelector(".nav-val");
        const sync = () => {
            value.textContent = t(mode === "roleplay" ? "personaModeRoleplay" : "personaModeDefault");
        };
        const touch = () => {
            revision += 1;
            row.dispatchEvent(new Event("change", { bubbles: true }));
        };
        sync();

        return {
            row,
            revision: () => revision,
            mode: () => mode,
            details: () => details,
            setMode(next) {
                mode = next === "roleplay" ? "roleplay" : "default";
                sync();
                touch();
            },
            setDetails(next) {
                details = String(next ?? "");
                touch();
            },
            values: () => ({ personaMode: mode, personaDetails: details }),
        };
    }

    function buildPersonaScreen(body, pickerOf) {
        const picker = pickerOf();
        if (!picker) return;
        let mode = picker.mode();

        const modeSelect = C.editorSelect(
            [
                { value: "default", label: t("personaModeDefault") },
                { value: "roleplay", label: t("personaModeRoleplay") },
            ],
            mode,
            t("personaMode"),
        );

        const details = T.h("textarea", {
            class: "textarea persona-details",
            placeholder: t("personaDetailsPlaceholder"),
            "aria-label": t("personaDetails"),
            rows: 14,
        });
        details.value = picker.details();
        details.addEventListener("keydown", (e) => e.stopPropagation());
        details.addEventListener("input", () => pickerOf()?.setDetails(details.value));

        const detailsField = C.fieldOf(t("personaDetails"), details);

        const sync = () => {
            detailsField.style.display = mode === "roleplay" ? "" : "none";
        };
        modeSelect.addEventListener("change", () => {
            mode = modeSelect.value;
            pickerOf()?.setMode(mode);
            sync();
        });
        sync();

        const section = T.h("div", { class: "set-section" });
        section.append(C.labeledRow(t("personaMode"), C.selectWrap(modeSelect)));
        section.append(T.h("div", { class: "set-desc", text: t("personaModeDesc") }));
        section.append(detailsField);
        body.append(section);
    }

    T.windows.define("persona", (parentId) => {
        if (!parentId) return null;
        const parent = () => T.windows.get(parentId);
        return {
            title: () => t("persona"),
            gone: () => !parent(),
            build(body) {
                buildPersonaScreen(body, () => parent()?.personaPicker);
            },
        };
    });

    T.windows.define("agentAdvanced", (parentId) => {
        if (!parentId) return null;
        const parent = () => T.windows.get(parentId);
        return {
            title: () => t("advanced"),
            gone: () => !parent(),
            build(body) {
                buildAdvancedScreen(body, () => parent()?.advancedPicker);
            },
        };
    });

    function buildBackgroundSwitch(agent) {
        const sw = C.switchEl(
            agent ? agent.backgroundTasks !== false : true,
            () => {
                // 저장 버튼을 누를 때 읽는다
            },
            t("agentBackground"),
        );
        const input = sw.querySelector("input");
        return {
            nodes: [
                T.h("hr", { class: "divider" }),
                C.labeledRow(t("agentBackground"), sw),
                T.h("div", { class: "set-desc", text: t("agentBackgroundDesc") }),
            ],
            value: () => input.checked,
        };
    }

    function saveErrorMessage(err) {
        const key = SAVE_ERROR_KEYS[err?.payload?.error || ""];
        return key ? `${t("saveFailed")}: ${t(key)}` : T.api.errorText(err, t("saveFailed"));
    }

    async function saveAgent(agent, body, host, photo) {
        try {
            let r = agent ? await T.api.updateAgent(agent.id, body) : await T.api.createAgent(body);
            const saved = r?.agent || agent;
            try {
                const withPhoto = await photo.commit(saved?.uuid);
                if (withPhoto) r = { ...withPhoto, agent: withPhoto.agents?.find((a) => a.uuid === saved.uuid) || saved };
            } catch (err) {
                T.toast.show("error", T.api.errorText(err, t("avatarSaveFailed")));
            }
            if (r && Array.isArray(r.agents)) {
                state.mergeSettingsLocal({ agents: r.agents });
                state.applyAgents(r);
            } else {
                const settings = await T.api.getSettings();
                if (settings) state.setSettings(settings);
                await C.refreshBots();
            }
            host.onSaved(r?.agent || agent);
        } catch (err) {
            T.toast.show("error", saveErrorMessage(err));
        }
    }

    function deleteAgent(agent, host) {
        T.api
            .deleteAgent(agent.id)
            .then((r) => {
                const agents = r && Array.isArray(r.agents) ? r.agents : [];
                state.mergeSettingsLocal({ agents });
                state.applyAgents(r || {});
                if (state.state.currentId === agent.uuid) {
                    const next = agents[0];
                    if (next && T.chat) T.chat.open(next.uuid);
                    else if (T.chat) T.chat.open(null);
                }
                host.onDeleted();
            })
            .catch((err) => {
                T.toast.show("error", err?.status === 400 ? t("lastBotTooltip") : T.api.errorText(err, t("saveFailed")));
            });
    }

    function agentEditor(agent, host, win) {
        const isNew = !agent;
        const settings = state.state.settings || {};
        const editor = T.h("div", { class: "agent-editor" });

        const name = T.h("input", { class: "input", type: "text", value: agent ? agent.name || "" : "", "aria-label": t("agentName") });
        name.addEventListener("keydown", (e) => e.stopPropagation());
        editor.append(C.labeledRow(t("agentName"), name));

        const presetPicker = buildPresetPicker(agent);
        editor.append(...presetPicker.rows);
        const photo = C.avatarPicker(agent, () => win.open(`photo:${win.id}`));
        win.photoPicker = photo;
        editor.append(photo.row);
        const colorPicker = buildColorPicker(agent, settings);
        editor.append(colorPicker.row);
        const personaPicker = buildPersonaPicker(agent, () => win.open(`persona:${win.id}`));
        win.personaPicker = personaPicker;
        editor.append(personaPicker.row);
        const backgroundSwitch = buildBackgroundSwitch(agent);
        editor.append(...backgroundSwitch.nodes);
        const advancedPicker = buildAdvancedPicker(agent, () => win.open(`agentAdvanced:${win.id}`));
        win.advancedPicker = advancedPicker;
        editor.append(T.h("hr", { class: "divider" }), advancedPicker.row);
        const label = host.saveLabel || t("save");
        const save = async () => {
            const n = name.value.trim();
            if (!n) {
                name.focus();
                return;
            }
            const body = {
                name: n,
                color: colorPicker.value(),
                backgroundTasks: backgroundSwitch.value(),
                ...personaPicker.values(),
                ...advancedPicker.values(),
                ...presetPicker.values(),
            };
            await saveAgent(agent, body, host, photo);
        };
        C.headAction(label, save);

        const botsCount = state.state.bots?.length || (state.state.settings?.agents?.length ?? 0);
        if (!isNew) {
            const del = C.actionRow(
                t("delete"),
                async () => {
                    if (await C.confirmDelete(agent.name)) deleteAgent(agent, host);
                },
                { danger: true, own: true },
            );
            editor.append(del);
            if (botsCount <= 1) {
                del.row.disabled = true;
                editor.append(T.h("div", { class: "set-desc", text: t("lastBotTooltip") }));
            }
        }

        const changed = C.trackForm(editor, () => `${colorPicker.value()}|${photo.value()}|${personaPicker.revision()}|${advancedPicker.revision()}`);
        editor.photo = photo;
        editor.changed = changed;
        return editor;
    }

    C.agentEditor = agentEditor;
})(window.Taby);
