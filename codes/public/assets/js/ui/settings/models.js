((T) => {
    "use strict";

    T.settingsCtx ??= {};
    const C = T.settingsCtx;
    const { state } = T;
    const t = (k, v) => T.i18n.t(k, v);

    const MODEL_KINDS = ["s.model", "s.preset", "s.pick", "s.profile", "s.profile-add"];

    function leaveModels() {
        if (!C.noneOpen((w) => MODEL_KINDS.includes(w.kind))) return;
        C.stopOauthPoll();
        forgetModelLists();
    }

    function settings() {
        return state.state.settings || {};
    }

    function profiles() {
        return Array.isArray(settings().profiles) ? settings().profiles : [];
    }

    function profileByUid(uid) {
        return profiles().find((p) => p.uid === uid) || null;
    }

    function presets() {
        return Array.isArray(settings().modelPresets) ? settings().modelPresets : [];
    }

    function presetByUid(uid) {
        return presets().find((p) => p.uid === uid) || null;
    }

    function defaultPreset() {
        return presets().find((p) => p.isDefault) || presets()[0] || null;
    }

    function providerMeta(profile) {
        const providers = settings().providers || [];
        return providers.find((p) => p.id === (profile?.providerId === "custom" ? "custom" : profile?.id)) || null;
    }

    function isOauthProfile(profile) {
        return /-oauth$/.test(String(profile?.type || ""));
    }

    function isCliProfile(profile) {
        return profile?.type === "claude-agent-sdk";
    }

    async function request(run) {
        try {
            const s = await run();
            if (s) state.setSettings(s);
            return s || {};
        } catch (err) {
            T.toast.show("error", T.api.errorText(err, t("saveFailed")));
            return null;
        }
    }

    const modelLists = new Map();
    const modelLoads = new Map();

    function listKey(profile) {
        return `${profile.uid}\n${profile.id}\n${profile.baseURL}\n${profile.apiKeySet}`;
    }

    async function fetchModels(profile, key) {
        modelLists.set(key, { loading: true });
        try {
            const r = await T.api.models({ profile: profile.uid });
            if (r?.suggestedBaseURL && profile.baseURL && r.suggestedBaseURL !== profile.baseURL) {
                await request(() => T.api.updateProviderProfile(profile.uid, { provider: { baseURL: r.suggestedBaseURL } }));
                T.toast.show("info", t("baseURLAdjusted", { url: r.suggestedBaseURL }));
            }
            modelLists.set(key, {
                models: Array.isArray(r?.models) ? r.models : [],
                routingModels: Array.isArray(r?.routingModels) ? r.routingModels : [],
            });
        } catch (err) {
            modelLists.set(key, { failed: true, error: T.api.errorText(err, t("modelsFailed")) });
        }
        refreshView();
    }

    function refreshView() {
        T.windows.refresh((w) => (w.kind === "s.preset" || w.kind === "s.pick") && !C.typingIn(w), { force: true });
        T.windows.refresh((w) => w.kind === "s.model" || w.kind === "s.efficiency" || w.kind === "s.agent");
    }

    function modelsOf(profile) {
        if (!profile) return { models: [], routingModels: [], loading: false };
        const key = listKey(profile);
        if (!modelLists.has(key)) {
            const run = fetchModels(profile, key).finally(() => modelLoads.delete(key));
            modelLoads.set(key, run);
        }
        return { models: [], routingModels: [], ...(modelLists.get(key) || { loading: true }) };
    }

    function retryModels(profile, win) {
        modelLists.delete(listKey(profile));
        win.rebuild();
    }

    function forgetModelLists() {
        modelLists.clear();
        pinLists.clear();
    }

    function modelLabel(profile, modelId) {
        if (!modelId) return "";
        if (modelId === "auto" && profile?.id === "github-copilot") return t("autoModel");
        return modelsOf(profile).models.find((m) => m.id === modelId)?.label || modelId;
    }

    function presetName(preset) {
        if (!preset) return "";
        if (preset.name) return preset.name;
        return modelLabel(profileByUid(preset.profile), preset.model) || t("modelNotChosen");
    }

    function thinkingLevelsFor(providerId) {
        const all = settings().thinkingLevelsByProvider || {};
        return all[providerId] || settings().thinkingLevels || [];
    }

    function thinkingLabel(providerId, level) {
        return thinkingLevelsFor(providerId).find((l) => l.value === level)?.label || level || "";
    }

    function globalCtxPercent() {
        return Number(settings().contextTriggerPercent) || 75;
    }

    function ctxOptions() {
        const list = settings().contextTriggerOptions;
        return Array.isArray(list) && list.length ? list : [50, 60, 70, 75, 80, 85, 90];
    }

    const CTX_TOKEN_OPTIONS = [100_000, 150_000, 200_000, 300_000];

    function ctxDefaultTokens() {
        return Number(settings().contextTriggerTokensDefault) || 500_000;
    }

    function ctxTokenLabel(tokens) {
        return t("presetCtxFixed", { n: `${Math.round(tokens / 1000)}K` });
    }

    function ctxLabel(draft) {
        if (Number(draft.contextTriggerTokens) > 0) return ctxTokenLabel(Number(draft.contextTriggerTokens));
        if (Number(draft.contextTriggerPercent) > 0) return `${draft.contextTriggerPercent}%`;
        return t("presetCtxDefault");
    }

    function contextWindowOf(profile, modelId) {
        return Number(modelsOf(profile).models.find((m) => m.id === modelId)?.contextWindow) || 0;
    }

    function ctxTokens(profile, modelId, pct) {
        const size = contextWindowOf(profile, modelId);
        return size ? `~${Math.round((size * pct) / 100).toLocaleString()}` : "";
    }

    function ctxDefaultSub(profile, modelId) {
        const size = contextWindowOf(profile, modelId);
        if (!size) return "";
        const pct = Math.round((size * globalCtxPercent()) / 100);
        return `~${Math.min(ctxDefaultTokens(), pct).toLocaleString()}`;
    }

    function ctxFixedTokens(profile, modelId, tokens) {
        const size = contextWindowOf(profile, modelId);
        if (!size) return "";
        return `~${Number(tokens).toLocaleString()}`;
    }

    function retryOptions() {
        const list = settings().retryCountOptions;
        return Array.isArray(list) && list.length ? list : [0, 1, 4, 8, 16, 32, 64];
    }

    function retryLabel(n) {
        return Number(n) > 0 ? t("retryCountTimes", { n }) : t("retryCountOff");
    }

    function presetSummary(preset) {
        const profile = profileByUid(preset.profile);
        const parts = [profile?.name || ""];
        if (preset.name && preset.model) parts.push(modelLabel(profile, preset.model));
        if (preset.thinkingLevel) parts.push(thinkingLabel(preset.providerId, preset.thinkingLevel));
        return parts.filter(Boolean).join(", ");
    }

    const pinLists = new Map();

    function pinsOf(profile, model) {
        const key = `${profile.uid}\n${model}`;
        if (!pinLists.has(key)) {
            pinLists.set(key, { loading: true });
            T.api
                .openRouterProviders(model, profile.uid)
                .then((r) => {
                    pinLists.set(key, {
                        providers: Array.isArray(r?.providers) ? r.providers : [],
                        alias: Boolean(r?.alias),
                        resolved: r?.resolved || "",
                    });
                })
                .catch((err) => {
                    pinLists.set(key, { failed: true, error: T.api.errorDetail(err) });
                })
                .finally(refreshView);
        }
        return { providers: [], ...pinLists.get(key) };
    }

    function pinLabel(profile, model, tag) {
        if (!tag) return t("openRouterPinAuto");
        return pinsOf(profile, model).providers?.find((p) => p.tag === tag)?.name || tag;
    }

    function searchList({ items, current, placeholder, onPick, emptyText, filter = { q: "" }, search: withSearch = true }) {
        const panel = T.h("div", { class: "models-panel" });
        const search = T.h("input", {
            class: "input",
            type: "search",
            placeholder,
            "aria-label": placeholder,
            value: filter.q,
            spellcheck: "false",
        });
        const list = T.h("div", { class: "models-list", role: "radiogroup", "aria-label": placeholder });
        const render = () => {
            const q = search.value.trim().toLowerCase();
            const shown = items.filter((it) => !q || it.value.toLowerCase().includes(q) || String(it.label).toLowerCase().includes(q));
            list.replaceChildren();
            if (!shown.length) {
                list.append(T.h("div", { class: "empty-note", text: emptyText }));
                return;
            }
            for (const it of shown) {
                const selected = it.value === current;
                list.append(
                    T.h(
                        "button",
                        {
                            type: "button",
                            class: `radio-row${selected ? " selected" : ""}`,
                            role: "radio",
                            "aria-checked": String(selected),
                            onclick: () => onPick(it.value),
                        },
                        [
                            T.h("div", { class: "model-main" }, [
                                T.h("div", { class: "model-label", text: it.label }),
                                it.sub
                                    ? T.h("div", { class: "model-sub" }, [T.h("span", { class: "model-id", text: it.sub }), it.extra || null])
                                    : null,
                            ]),
                            selected ? T.icon("check", "sel-check") : null,
                        ],
                    ),
                );
            }
        };
        search.addEventListener("input", () => {
            filter.q = search.value;
            render();
        });
        search.addEventListener("keydown", (e) => e.stopPropagation());
        render();
        if (withSearch) panel.append(search);
        panel.append(list);
        return panel;
    }

    function modelItems(profile, models) {
        const items = models.map((m) => ({
            value: m.id,
            label: m.label || m.id,
            sub: Number(m.contextWindow) > 0 ? `${m.id}, ${Number(m.contextWindow).toLocaleString()}` : m.id,
            extra:
                m.supportsVision === true
                    ? T.h("span", { class: "model-vision", "data-tip": t("visionSupported"), "aria-label": t("vision") }, [T.icon("eye")])
                    : null,
        }));
        if (profile?.id === "github-copilot" && !items.some((it) => it.value === "auto")) {
            items.unshift({ value: "auto", label: t("autoModel"), sub: t("autoModelUseDesc") });
        }
        return items;
    }

    function manualModelInput(current, onSave) {
        const input = T.h("input", {
            class: "input",
            type: "text",
            value: current || "",
            placeholder: t("manualModelPlaceholder"),
            "aria-label": t("manualModel"),
            spellcheck: "false",
        });
        const commit = () => {
            const v = input.value.trim();
            if (v) onSave(v);
        };
        input.addEventListener("keydown", (e) => {
            e.stopPropagation();
            if (e.key === "Enter" && !e.isComposing) commit();
        });
        return [C.labeledRow(t("manualModel"), input), C.actionRow(t("save"), commit)];
    }

    function draftOf(preset) {
        const fallbackProfile = defaultPreset()?.profile || profiles()[0]?.uid || "";
        return {
            name: preset?.name || "",
            profile: preset?.profile || fallbackProfile,
            model: preset?.model || "",
            thinkingLevel: preset ? preset.thinkingLevel || "" : defaultPreset()?.thinkingLevel || "",
            openRouterPin: preset?.openRouterPin || "",
            autoModelCandidates: preset?.autoModelCandidates ? [...preset.autoModelCandidates] : [],
            contextTriggerPercent: Number(preset?.contextTriggerPercent) || 0,
            contextTriggerTokens: Number(preset?.contextTriggerTokens) || 0,
            retryCount: Number.isFinite(Number(preset?.retryCount)) ? Number(preset.retryCount) : 1,
        };
    }

    T.windows.define("s.preset", (arg) => {
        if (!arg) return null;
        const uid = arg === "new" ? null : arg;
        let draft = null;
        let orig = "";
        return {
            title: () => (uid ? presetName(presetByUid(uid)) || t("modelsTab") : t("addPreset")),
            on: ["settings"],
            gone: () => Boolean(uid && state.state.settings && !presetByUid(uid)),
            onClose: leaveModels,
            build(body, win) {
                const preset = uid ? presetByUid(uid) : null;
                if (!state.state.settings || (uid && !preset)) {
                    body.append(T.h("div", { class: "empty-note", text: t("offlineNote") }));
                    return;
                }
                if (!draft) {
                    draft = draftOf(preset);
                    orig = JSON.stringify(draft);
                }
                win.draft = draft;
                const sec = T.h("div", { class: "set-section" });
                body.append(sec);
                buildPresetEditor(sec, win, preset, draft, orig);
            },
        };
    });

    function buildPresetEditor(sec, win, preset, draft, orig) {
        const profile = profileByUid(draft.profile);
        const pick = (what) => () => win.open(`s.pick:${what}:${win.id}`);

        const name = T.h("input", {
            class: "input",
            type: "text",
            value: draft.name,
            maxlength: "60",
            placeholder: modelLabel(profile, draft.model) || t("presetName"),
            "aria-label": t("presetName"),
        });
        name.addEventListener("input", () => {
            draft.name = name.value;
        });
        name.addEventListener("keydown", (e) => e.stopPropagation());
        sec.append(C.labeledRow(t("presetName"), name));

        sec.append(C.navRow(t("provider"), profile?.name || "", pick("profile")));
        if (profile && !profileReady(profile)) sec.append(T.h("div", { class: "set-desc", text: t("presetProviderNotReady") }));
        sec.append(C.navRow(t("model"), modelLabel(profile, draft.model) || t("modelNotChosen"), pick("model")));
        if (profile?.id === "openrouter" && draft.model) {
            sec.append(C.navRow(t("openRouterPin"), pinLabel(profile, draft.model, draft.openRouterPin), pick("pin")));
        }
        const levels = thinkingLevelsFor(profile?.id);
        if (levels.length) {
            if (!levels.some((l) => l.value === draft.thinkingLevel)) {
                draft.thinkingLevel = levels.find((l) => l.value === "medium")?.value || levels[0].value;
            }
            sec.append(C.navRow(t("thinkingLevel"), thinkingLabel(profile?.id, draft.thinkingLevel), pick("thinking")));
        }
        sec.append(C.navRow(t("ctxFillLimit"), ctxLabel(draft), pick("ctx")));
        sec.append(C.navRow(t("retryOnError"), retryLabel(draft.retryCount), pick("retry")));

        if (profile?.id === "github-copilot" && draft.model === "auto") autoCandidateRows(sec, profile, draft);

        if (preset) {
            sec.append(T.h("hr", { class: "divider" }));
            if (preset.isDefault) sec.append(T.h("div", { class: "set-desc", text: t("presetIsDefault") }));
            else sec.append(C.actionRow(t("presetMakeDefault"), () => makeDefault(win, preset), { own: true }));
            if (presets().length > 1) sec.append(C.actionRow(t("delete"), () => deletePreset(win, preset), { danger: true, own: true }));
        }

        C.headAction(preset ? t("save") : t("create"), () => savePreset(win, preset?.uid || null, draft));
        T.windows.slot.dirty = () => Boolean(draft.model) && (!preset || JSON.stringify(draft) !== orig);
    }

    function autoCandidateRows(sec, profile, draft) {
        sec.append(C.fieldLabel(t("autoModelRouting")), T.h("div", { class: "set-desc", text: t("autoModelRoutingDesc") }));
        const list = modelsOf(profile);
        if (!list.routingModels.length) {
            sec.append(T.h("div", { class: "empty-note", text: list.loading ? t("loadingModels") : t("autoModelNoRouting") }));
            return;
        }
        for (const model of list.routingModels) {
            const label = model.label || model.id;
            sec.append(
                C.labeledRow(
                    label,
                    C.switchEl(
                        draft.autoModelCandidates.includes(model.id),
                        (on) => {
                            const next = new Set(draft.autoModelCandidates);
                            if (on) next.add(model.id);
                            else next.delete(model.id);
                            draft.autoModelCandidates = [...next];
                        },
                        label,
                    ),
                ),
            );
        }
    }

    async function savePreset(win, uid, draft) {
        if (!draft.model) {
            T.toast.show("error", t("modelNotChosen"));
            return;
        }
        const body = { ...draft, name: draft.name.trim() };
        const s = await request(() => (uid ? T.api.updateModelPreset(uid, body) : T.api.createModelPreset(body)));
        if (!s) return;
        void win.close({ force: true });
    }

    async function makeDefault(win, preset) {
        if (await request(() => T.api.defaultModelPreset(preset.uid))) win.rebuild();
    }

    async function deletePreset(win, preset) {
        if (!(await C.confirmDelete(presetName(preset)))) return;
        if (!(await request(() => T.api.deleteModelPreset(preset.uid)))) return;
        void win.close({ force: true });
    }

    const PICK_TITLES = {
        model: "model",
        pin: "openRouterPin",
        profile: "provider",
        thinking: "thinkingLevel",
        ctx: "ctxFillLimit",
        retry: "retryOnError",
    };

    T.windows.define("s.pick", (arg) => {
        const i = (arg || "").indexOf(":");
        if (i < 0) return null;
        const what = arg.slice(0, i);
        const parentId = arg.slice(i + 1);
        if (!PICK_TITLES[what]) return null;
        const parent = () => T.windows.get(parentId);
        if (!parent()) return null;
        const filter = { q: "" };
        return {
            title: () => t(PICK_TITLES[what]),
            on: ["settings"],
            gone: () => !parent()?.draft,
            build(body, win) {
                const host = parent();
                if (!host?.draft) return;
                const done = () => {
                    host.rebuild();
                    void win.close({ force: true });
                };
                const sec = T.h("div", { class: "set-section" });
                body.append(sec);
                buildPick(sec, { what, draft: host.draft, filter, done, win });
            },
        };
    });

    function buildPick(sec, p) {
        const { draft, filter, done } = p;
        if (p.what === "profile") {
            buildProfilePick(sec, draft, done);
            return;
        }
        const profile = profileByUid(draft.profile);
        if (!profile) {
            sec.append(T.h("div", { class: "empty-note", text: "-" }));
            return;
        }
        if (p.what === "pin") {
            buildPinPick(sec, p, profile);
            return;
        }
        if (p.what === "thinking") {
            const levels = thinkingLevelsFor(profile.id);
            sec.append(
                searchList({
                    items: levels.map((l) => ({ value: l.value, label: l.label || l.value })),
                    current: draft.thinkingLevel,
                    placeholder: t("thinkingLevel"),
                    search: false,
                    emptyText: "-",
                    onPick(v) {
                        draft.thinkingLevel = v;
                        done();
                    },
                }),
            );
            return;
        }
        if (p.what === "ctx") {
            const currentTokens = Number(draft.contextTriggerTokens) || 0;
            const currentPercent = Number(draft.contextTriggerPercent) || 0;
            const pct = globalCtxPercent();
            const items = [
                { value: "default", label: t("presetCtxDefault"), sub: ctxDefaultSub(profile, draft.model) },
                ...ctxOptions().map((n) => ({ value: `pct:${n}`, label: `${n}%`, sub: ctxTokens(profile, draft.model, n) })),
                ...CTX_TOKEN_OPTIONS.map((n) => ({ value: `tokens:${n}`, label: ctxTokenLabel(n), sub: ctxFixedTokens(profile, draft.model, n) })),
            ];
            sec.append(
                searchList({
                    items,
                    current: currentTokens > 0 ? `tokens:${currentTokens}` : currentPercent > 0 ? `pct:${currentPercent}` : "default",
                    placeholder: t("ctxFillLimit"),
                    search: false,
                    emptyText: "-",
                    onPick(v) {
                        const [kind, value] = String(v).split(":");
                        draft.contextTriggerPercent = kind === "pct" ? Number(value) || 0 : 0;
                        draft.contextTriggerTokens = kind === "tokens" ? Number(value) || 0 : 0;
                        done();
                    },
                }),
                T.h("div", { class: "set-desc", text: t("presetCtxDesc", { pct, n: `${Math.round(ctxDefaultTokens() / 1000)}K` }) }),
            );
            return;
        }
        if (p.what === "retry") {
            sec.append(
                searchList({
                    items: retryOptions().map((n) => ({ value: String(n), label: retryLabel(n) })),
                    current: String(Number(draft.retryCount) || 0),
                    placeholder: t("retryOnError"),
                    search: false,
                    emptyText: "-",
                    onPick(v) {
                        draft.retryCount = Number(v) || 0;
                        done();
                    },
                }),
                T.h("div", { class: "set-desc", text: t("presetRetryDesc") }),
            );
            return;
        }
        const pick = (id) => {
            if (id !== draft.model) {
                draft.model = id;
                draft.openRouterPin = "";
            }
            done();
        };
        const list = modelsOf(profile);
        if (list.loading) {
            sec.append(T.h("div", { class: "empty-note", text: t("loadingModels") }));
            return;
        }
        if (list.failed) {
            sec.append(
                T.h("div", { class: "set-desc", text: list.error }),
                ...manualModelInput(draft.model, pick),
                C.actionRow(t("retry"), () => retryModels(profile, p.win)),
            );
            return;
        }
        sec.append(
            searchList({
                items: modelItems(profile, list.models),
                current: draft.model,
                placeholder: t("searchModels"),
                emptyText: t("noModels"),
                filter,
                onPick: pick,
            }),
        );
        if (!list.models.length) sec.append(...manualModelInput(draft.model, pick));
    }

    function buildProfilePick(sec, draft, done) {
        sec.append(
            searchList({
                items: profiles().map((p) => ({ value: p.uid, label: p.name, sub: profileStatus(p) })),
                current: draft.profile,
                placeholder: t("provider"),
                search: false,
                emptyText: "-",
                onPick(uid) {
                    if (uid !== draft.profile) {
                        draft.profile = uid;
                        const next = profileByUid(uid);
                        draft.model = next?.id === "github-copilot" ? "auto" : "";
                        draft.openRouterPin = "";
                        draft.autoModelCandidates = [];
                        if (!thinkingLevelsFor(next?.id).some((l) => l.value === draft.thinkingLevel)) draft.thinkingLevel = "";
                    }
                    done();
                },
            }),
        );
    }

    function buildPinPick(sec, { draft, filter, done, win }, profile) {
        sec.append(T.h("div", { class: "set-desc", text: t("openRouterPinDesc") }));
        const pins = pinsOf(profile, draft.model);
        if (pins.loading) {
            sec.append(T.h("div", { class: "empty-note", text: t("openRouterPinLoading") }));
            return;
        }
        if (pins.failed) {
            sec.append(
                T.h("div", { class: "empty-note", text: t("openRouterPinFailed") }),
                pins.error ? T.h("div", { class: "set-desc", text: pins.error }) : null,
                C.actionRow(t("openRouterPinRetry"), () => {
                    pinLists.delete(`${profile.uid}\n${draft.model}`);
                    win.rebuild();
                }),
            );
            return;
        }
        if (pins.alias) {
            sec.append(
                T.h("div", {
                    class: "set-desc",
                    text: pins.resolved ? t("openRouterPinAlias", { model: pins.resolved }) : t("openRouterPinAliasUnknown"),
                }),
            );
        }
        const items = [{ value: "", label: t("openRouterPinAuto"), sub: t("openRouterPinAutoDesc") }];
        if (draft.openRouterPin && !pins.providers.some((p) => p.tag === draft.openRouterPin)) {
            items.push({ value: draft.openRouterPin, label: draft.openRouterPin, sub: t("openRouterPinUnavailable") });
        }
        for (const p of pins.providers) items.push({ value: p.tag, label: p.name || p.tag, sub: p.tag });
        sec.append(
            searchList({
                items,
                current: draft.openRouterPin,
                placeholder: t("openRouterPinSearch"),
                emptyText: t("openRouterPinEmpty"),
                filter,
                onPick(tag) {
                    draft.openRouterPin = tag;
                    done();
                },
            }),
        );
    }

    function profileReady(profile) {
        return profile.apiKeySet || isOauthProfile(profile) || isCliProfile(profile);
    }

    function profileStatus(profile) {
        let where = profile.label;
        if (profile.providerId === "custom" && profile.baseURL) {
            try {
                where = new URL(profile.baseURL).host;
            } catch {
                where = profile.baseURL;
            }
        }
        const parts = [where === profile.name ? "" : where];
        if (!isOauthProfile(profile) && !isCliProfile(profile)) parts.push(profile.apiKeySet ? t("apiKeyPresent") : t("apiKeyMissing"));
        return parts.filter(Boolean).join(", ");
    }

    function textInput(value, aria, placeholder = "") {
        const input = T.h("input", { class: "input", type: "text", value, placeholder, "aria-label": aria, spellcheck: "false" });
        input.addEventListener("keydown", (e) => e.stopPropagation());
        return input;
    }

    function apiKeyRows(profile, meta, { keyOpen, editKey, onEnter }) {
        const rows = [];
        let input = null;
        if (profile.apiKeySet && !keyOpen) {
            rows.push(C.navRow(t("apiKey"), t("apiKeySaved"), editKey));
        } else {
            const keyRow = C.secretInput({
                placeholder: profile.apiKeySet ? "••••••••" : meta?.apiKeyOptional ? "" : "sk-…",
                aria: t("apiKey"),
                onEnter,
            });
            input = keyRow.querySelector("input");
            rows.push(C.labeledRow(t("apiKey"), keyRow));
        }
        if (meta?.keysUrl) {
            rows.push(T.h("a", { class: "key-hint", href: meta.keysUrl, target: "_blank", rel: "noopener noreferrer", text: `${t("getApiKey")} ↗` }));
        }
        return { rows, input };
    }

    T.windows.define("s.profile", (uid) => {
        if (!uid) return null;
        let keyOpen = false;
        return {
            title: () => profileByUid(uid)?.name || t("provider"),
            on: ["settings"],
            gone: () => Boolean(state.state.settings && !profileByUid(uid)),
            onClose: leaveModels,
            build(body, win) {
                const profile = profileByUid(uid);
                if (!profile) {
                    body.append(T.h("div", { class: "empty-note", text: t("offlineNote") }));
                    return;
                }
                const sec = T.h("div", { class: "set-section" });
                body.append(sec);
                buildProfileEditor(sec, win, profile, {
                    keyOpen,
                    editKey() {
                        keyOpen = true;
                        win.rebuild();
                    },
                });
            },
        };
    });

    function buildProfileEditor(sec, win, profile, key) {
        const meta = providerMeta(profile);
        const form = T.h("div", { class: "agent-editor" });
        const name = textInput(profile.name, t("profileName"));
        name.maxLength = 60;
        form.append(C.labeledRow(t("profileName"), name));
        const url =
            profile.providerId === "custom" || meta?.needsBaseURL
                ? textInput(profile.baseURL || "", t("baseURL"), "https://api.example.com/v1")
                : null;
        if (url) form.append(C.labeledRow(t("baseURL"), url));

        let keyRows = null;
        const save = () => saveProfile(win, profile, { name, url, key: keyRows?.input });
        if (isOauthProfile(profile)) form.append(T.h("hr", { class: "divider" }), C.oauthSection(profile.id));
        else if (isCliProfile(profile)) form.append(T.h("hr", { class: "divider" }), C.cliLoginSection());
        else {
            keyRows = apiKeyRows(profile, meta, { ...key, onEnter: save });
            form.append(...keyRows.rows);
        }
        for (const el of [name, url]) {
            el?.addEventListener("keydown", (e) => {
                if (e.key === "Enter" && !e.isComposing) void save();
            });
        }
        sec.append(form);

        sec.append(T.h("hr", { class: "divider" }));
        if (profile.presets) sec.append(T.h("div", { class: "set-desc", text: t("profileUsedBy", { n: profile.presets }) }));
        const del = C.actionRow(t("delete"), () => deleteProfile(win, profile), { danger: true, own: true });
        del.row.disabled = profile.presets > 0 || profiles().length <= 1;
        sec.append(del);

        C.headAction(t("save"), save);
        C.trackForm(form);
    }

    async function saveProfile(win, profile, { name, url, key }) {
        const body = {};
        const n = name.value.trim();
        if (n !== profile.name) body.name = n;
        const provider = {};
        if (url && url.value.trim() !== (profile.baseURL || "")) provider.baseURL = url.value.trim();
        const apiKey = key?.value.trim() || "";
        if (apiKey) provider.apiKey = apiKey;
        if (Object.keys(provider).length) body.provider = provider;
        if (!Object.keys(body).length) return;
        if (!(await request(() => T.api.updateProviderProfile(profile.uid, body)))) return;
        if (apiKey) T.toast.show("info", t("apiKeySavedToast"));
        void win.close({ force: true });
    }

    async function deleteProfile(win, profile) {
        if (!(await C.confirmDelete(profile.name))) return;
        if (!(await request(() => T.api.deleteProviderProfile(profile.uid)))) return;
        void win.close({ force: true });
    }

    T.windows.define("s.profile-add", (arg) =>
        arg == null
            ? {
                  title: () => t("addProvider"),
                  on: ["settings"],
                  onClose: leaveModels,
                  build(body, win) {
                      const sec = T.h("div", { class: "set-section" });
                      body.append(sec);
                      sec.append(T.h("div", { class: "set-desc", text: t("addProviderDesc") }));
                      let busy = false;
                      for (const p of settings().providers || []) {
                          sec.append(
                              C.navRow(p.label || p.id, "", async () => {
                                  if (busy) return;
                                  busy = true;
                                  const s = await request(() => T.api.addProviderProfile(p.id));
                                  busy = false;
                                  if (s?.createdProfile) win.replace(`s.profile:${s.createdProfile}`);
                              }),
                          );
                      }
                  },
              }
            : null,
    );

    T.windows.define("s.adv", (arg) =>
        arg == null
            ? {
                  title: () => t("advanced"),
                  on: ["settings"],
                  build(body) {
                      const s = state.state.settings;
                      if (!s) {
                          body.append(T.h("div", { class: "empty-note", text: t("offlineNote") }));
                          return;
                      }
                      const sec = T.h("div", { class: "set-section" });
                      body.append(sec);
                      C.buildModelAdvanced(sec, s);
                  },
              }
            : null,
    );

    function presetRows(sec, win) {
        sec.append(C.fieldLabel(t("modelPresets")), T.h("div", { class: "set-desc", text: t("modelPresetsDesc") }));
        for (const p of presets()) {
            sec.append(
                C.itemRow({
                    name: presetName(p),
                    badge: p.isDefault ? t("presetDefaultBadge") : "",
                    sub: presetSummary(p),
                    onclick: () => win.open(`s.preset:${p.uid}`),
                }),
            );
        }
        sec.append(C.actionRow(t("addPreset"), () => win.open("s.preset:new"), { icon: "plus" }));
    }

    function profileRows(sec, win) {
        sec.append(C.fieldLabel(t("providers")), T.h("div", { class: "set-desc", text: t("providersDesc") }));
        for (const p of profiles()) {
            sec.append(
                C.itemRow({
                    name: p.name,
                    sub: profileStatus(p),
                    onclick: () => win.open(`s.profile:${p.uid}`),
                }),
            );
        }
        sec.append(C.actionRow(t("addProvider"), () => win.open("s.profile-add"), { icon: "plus" }));
    }

    C.defineTab("model", {
        onClose: leaveModels,
        build(body, win) {
            const s = state.state.settings;
            if (!s || !(s.providers || []).length) {
                body.append(T.h("div", { class: "empty-note", text: t("offlineNote") }));
                return;
            }
            const sec = T.h("div", { class: "set-section" });
            body.append(sec);
            presetRows(sec, win);
            sec.append(T.h("hr", { class: "divider" }));
            profileRows(sec, win);
            sec.append(
                T.h("hr", { class: "divider" }),
                C.navRow(t("advanced"), "", () => win.open("s.adv")),
            );
        },
    });

    C.modelPresets = presets;
    C.modelPresetByUid = presetByUid;
    C.defaultModelPreset = defaultPreset;
    C.modelPresetName = presetName;
    C.forgetModelLists = forgetModelLists;
})(window.Taby);
