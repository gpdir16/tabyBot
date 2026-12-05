((T) => {
    "use strict";

    const C = T.settingsCtx;
    const { state } = T;
    const t = (k, v) => T.i18n.t(k, v);
    const ON = ["bots", "settings"];

    function agentByUuid(uuid) {
        return C.agentList().find((a) => a.uuid === uuid) || null;
    }

    function groupById(id) {
        return (state.state.groups || []).find((g) => g.id === id) || null;
    }

    function closeAndGo(win, url) {
        void win?.close({ force: true, instant: true });
        T.util.pushUrl(T.windows.urlWith(url));
        T.app?.renderRoute();
    }

    function openChat(win, uuid) {
        if (!uuid) return;
        closeAndGo(win, `/a/${encodeURIComponent(uuid)}`);
        T.sidebar?.showChat?.();
    }

    function agentChecklist(agents, chosen) {
        const search = T.h("input", { class: "input", type: "search", placeholder: t("searchPlaceholder"), "aria-label": t("searchPlaceholder") });
        const list = T.h("div", { class: "folder-agents" });
        const rows = [];
        for (const a of agents) {
            const box = T.h("input", { type: "checkbox", "aria-label": a.name });
            box.checked = chosen.includes(a.uuid);
            box.addEventListener("change", () => {
                const at = chosen.indexOf(a.uuid);
                if (box.checked && at < 0) chosen.push(a.uuid);
                if (!box.checked && at >= 0) chosen.splice(at, 1);
            });
            const row = T.h("label", { class: "folder-agent" }, [
                T.chatAvatar(a),
                T.h("span", { class: "folder-agent-meta" }, [T.h("span", { class: "folder-agent-name", text: a.name || "?" })]),
                box,
                T.h("span", { class: "folder-check", "aria-hidden": "true" }, [T.icon("check", "icon-sm")]),
            ]);
            rows.push({ row, name: String(a.name || "").toLowerCase() });
            list.append(row);
        }
        const empty = T.h("div", { class: "empty-note", text: t("agentSearchEmpty"), hidden: true });
        search.addEventListener("input", () => {
            const q = search.value.trim().toLowerCase();
            let shown = 0;
            for (const r of rows) {
                const on = !q || r.name.includes(q);
                r.row.hidden = !on;
                if (on) shown += 1;
            }
            empty.hidden = shown > 0;
        });
        return [T.h("div", { class: "field" }, [search]), list, empty];
    }

    function agentRow(a, opts = {}) {
        const preset = C.modelPresetByUid(a.modelPreset) || C.defaultModelPreset();
        const row = C.itemRow({ name: a.name, sub: C.modelPresetName(preset), ...opts });
        row.classList.add("ci-agent-row");
        row.prepend(T.chatAvatar(a));
        return row;
    }

    function fmtNum(n, lang) {
        try {
            return Number(n).toLocaleString(lang);
        } catch {
            return String(n);
        }
    }

    function actStat(stats, lang) {
        const parts = [];
        if (stats.modelCallCount != null) parts.push(t("statModelCalls", { n: fmtNum(stats.modelCallCount, lang) }));
        if (stats.toolCallCount != null) parts.push(t("statToolCalls", { n: fmtNum(stats.toolCallCount, lang) }));
        if (stats.tokensUsed != null && stats.contextWindow) {
            parts.push(t("statTokens", { used: fmtNum(stats.tokensUsed, lang), window: fmtNum(stats.contextWindow, lang) }));
        }
        return parts.join(" · ");
    }

    function actTime(at) {
        const d = new Date(at);
        if (!Number.isFinite(d.getTime())) return "";
        const days = T.time.dayDiff(new Date(), d);
        try {
            if (days <= 0) return T.time.format(d, { hour: "numeric", minute: "2-digit" });
            return T.time.format(d, { month: "numeric", day: "numeric" });
        } catch {
            return "";
        }
    }

    function contextRing(stats, lang) {
        const used = Number(stats?.tokensUsed) || 0;
        const win = Number(stats?.contextWindow) || 0;
        const pct = win ? Math.min(1, used / win) : 0;
        const R = 26;
        const C = 2 * Math.PI * R;
        const wrap = T.h("div", { class: "ci-ring-wrap" });
        wrap.innerHTML = `<svg class="ci-ring" viewBox="0 0 64 64" aria-hidden="true">
            <circle class="ci-ring-track" cx="32" cy="32" r="${R}"></circle>
            <circle class="ci-ring-fill" cx="32" cy="32" r="${R}" stroke-dasharray="${C.toFixed(1)}" stroke-dashoffset="${(C * (1 - pct)).toFixed(1)}"></circle>
        </svg>`;
        const pctText = win ? `${Math.round(pct * 100)}%` : "–";
        wrap.append(
            T.h("span", { class: "ci-ring-pct", text: pctText }),
            T.h("span", {
                class: "ci-ring-label",
                text: win ? t("statTokens", { used: fmtNum(used, lang), window: fmtNum(win, lang) }) : t("activityEmpty"),
            }),
        );
        return wrap;
    }

    function turnRow(uuid, index, turn) {
        return T.h(
            "button",
            {
                type: "button",
                class: "set-row nav-row",
                onclick: () => T.windows.open(`i.turn-raw:${uuid}/${index}`, { from: `i.activity:${uuid}` }),
            },
            [
                T.h("span", { class: "set-label", text: t("turnLabel", { n: index + 1 }) }),
                T.h("span", { class: "nav-val", text: actTime(turn.at) }),
                T.icon("chevron", "nav-chev"),
            ],
        );
    }

    async function renderActivity(pane, convId) {
        pane.replaceChildren(T.h("div", { class: "empty-note", text: t("loading") }));
        let data;
        try {
            const res = await T.api.activity(convId);
            data = res?.data || res;
        } catch {
            pane.replaceChildren(T.h("div", { class: "empty-note", text: t("loadFailed") }));
            return;
        }
        const lang = T.i18n.getLang();
        const turns = Array.isArray(data?.turns) ? data.turns : [];
        const start = Math.max(0, Number(data?.turnStart) || 0);
        const sec = T.h("div", { class: "set-section" });
        if (!turns.length) {
            sec.append(T.h("div", { class: "empty-note", text: t("activityEmpty") }));
            pane.replaceChildren(sec);
            return;
        }
        const lastStats = [...turns].reverse().find((turn) => turn.stats)?.stats || null;
        sec.append(T.h("div", { class: "field-label", text: t("activityContext") }));
        sec.append(T.h("div", { class: "set-group" }, [contextRing(lastStats, lang)]));
        sec.append(C.fieldLabel(t("turnsAll")));
        const list = T.h("div", { class: "set-group" });
        for (let i = turns.length - 1; i >= 0; i--) list.append(turnRow(convId, start + i, turns[i]));
        sec.append(list);
        pane.replaceChildren(sec);
    }

    function activityScreen(uuid) {
        return {
            on: [...ON, "turns"],
            gone: () => !state.chatByUuid(uuid),
            title: () => t("activityTitle"),
            build(body) {
                void renderActivity(body, uuid);
            },
        };
    }

    const FRIENDLY_KEYS = [
        "title",
        "name",
        "text",
        "question",
        "content",
        "message",
        "path",
        "command",
        "url",
        "status",
        "state",
        "agent",
        "session",
    ];
    const clip = (s, n = 300) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

    function friendlyValue(v) {
        if (v == null) return "";
        if (typeof v !== "object") return String(v);
        const picked = [];
        for (const k of FRIENDLY_KEYS) {
            const val = v[k];
            if (typeof val === "string" && val.trim()) picked.push(val.trim());
            else if (typeof val === "number" || typeof val === "boolean") picked.push(String(val));
        }
        return clip(picked.length ? picked.join(" · ") : JSON.stringify(v), 200);
    }

    function isEmptyValue(v) {
        return Array.isArray(v) ? !v.length : typeof v === "object" && v !== null && !Object.keys(v).length;
    }

    function kvRows(obj) {
        if (obj == null) return [];
        if (typeof obj !== "object") return [{ v: clip(String(obj)) }];
        const rows = [];
        for (const [k, v] of Object.entries(obj)) {
            if (k === "ok") continue;
            if (isEmptyValue(v)) continue;
            if (Array.isArray(v)) {
                for (const el of v) rows.push({ k, v: clip(friendlyValue(el)), full: clip(JSON.stringify(el), 2000) });
                continue;
            }
            if (typeof v === "object") {
                rows.push({ k, v: clip(friendlyValue(v)), full: clip(JSON.stringify(v), 2000) });
                continue;
            }
            const s = String(v);
            if (!s) continue;
            rows.push({ k, v: clip(s), full: s });
        }
        return rows;
    }

    function textRow(text) {
        return T.h("div", { class: "set-row ci-turn-row" }, [T.h("span", { class: "set-label", text })]);
    }

    function kvRow(row, danger) {
        return T.h("div", { class: "set-row", title: row.full || row.v }, [
            T.h("span", { class: "set-label", text: row.k || "" }),
            T.h("span", { class: "nav-val", ...(danger ? { style: "color: var(--danger)" } : {}), text: row.v }),
        ]);
    }

    function argSummary(args) {
        if (!args || typeof args !== "object") return friendlyValue(args);
        const vals = [];
        for (const v of Object.values(args)) {
            if (typeof v === "string" && v.trim()) vals.push(v.trim());
            else if (typeof v === "number" || typeof v === "boolean") vals.push(String(v));
        }
        return clip(vals.join(" · "), 60);
    }

    function callRow(uuid, turnIndex, flatIndex, call, raw = false) {
        const failed = call.result && typeof call.result === "object" && (call.result.error || call.result.ok === false);
        const kind = raw ? "i.tool-raw" : "i.tool";
        const from = `${raw ? "i.turn-raw" : "i.turn"}:${uuid}/${turnIndex}`;
        return T.h(
            "button",
            {
                type: "button",
                class: "set-row nav-row",
                onclick: () => T.windows.open(`${kind}:${uuid}/${turnIndex}/${flatIndex}`, { from }),
            },
            [
                T.h("span", { class: "set-label", text: call.name }),
                T.h("span", {
                    class: "nav-val",
                    ...(failed ? { style: "color: var(--danger)" } : {}),
                    text: argSummary(call.args) || (failed ? t("dResultFail") : ""),
                }),
                T.icon("chevron", "nav-chev"),
            ],
        );
    }

    async function renderTurnDetail(pane, uuid, index, raw = false) {
        pane.replaceChildren(T.h("div", { class: "empty-note", text: t("loading") }));
        let data;
        try {
            data = await T.api.turnDetail(uuid, index, raw);
        } catch {
            pane.replaceChildren(T.h("div", { class: "empty-note", text: t("loadFailed") }));
            return;
        }
        const lang = T.i18n.getLang();
        const sec = T.h("div", { class: "set-section" });
        sec.append(
            T.h("div", { class: "set-desc", text: [actTime(data.at), data.stats ? actStat(data.stats, lang) : ""].filter(Boolean).join(" · ") }),
        );
        if (!data.items?.length) {
            sec.append(T.h("div", { class: "empty-note", text: t("turnEmpty") }));
            pane.replaceChildren(sec);
            return;
        }
        let flatCallIndex = 0;
        for (const item of data.items) {
            if (item.kind === "user") {
                sec.append(C.fieldLabel(t("dUser")));
                sec.append(T.h("div", { class: "set-group" }, [textRow(item.text)]));
                continue;
            }
            if (item.kind === "say" || item.kind === "assistant") {
                if (item.text) {
                    sec.append(C.fieldLabel(item.kind === "say" ? t("dSay") : t("dAssistant")));
                    sec.append(T.h("div", { class: "set-group" }, [textRow(item.text)]));
                }
                if (item.calls?.length) {
                    sec.append(C.fieldLabel(t("dTool")));
                    const group = T.h("div", { class: "set-group" });
                    for (const call of item.calls) group.append(callRow(uuid, index, flatCallIndex++, call, raw));
                    sec.append(group);
                }
                continue;
            }
            if (item.kind === "ask") {
                sec.append(C.fieldLabel(item.secret ? t("dSecret") : t("dAsk")));
                sec.append(T.h("div", { class: "set-group" }, [textRow(item.question)]));
            }
        }
        pane.replaceChildren(sec);
    }

    function turnScreen(arg, raw = false) {
        const slash = String(arg || "").lastIndexOf("/");
        if (slash < 0) return null;
        const uuid = arg.slice(0, slash);
        const index = Number(arg.slice(slash + 1));
        if (!uuid || !Number.isInteger(index) || index < 0) return null;
        return {
            on: ON,
            gone: () => !state.chatByUuid(uuid),
            title: () => t("turnDetailTitle"),
            build(body) {
                void renderTurnDetail(body, uuid, index, raw);
            },
        };
    }

    async function renderToolDetail(pane, uuid, turnIndex, callIndex, raw = false) {
        pane.replaceChildren(T.h("div", { class: "empty-note", text: t("loading") }));
        let data;
        try {
            data = await T.api.turnDetail(uuid, turnIndex, raw);
        } catch {
            pane.replaceChildren(T.h("div", { class: "empty-note", text: t("loadFailed") }));
            return;
        }
        const call = (data.items || []).flatMap((it) => it.calls || [])[callIndex];
        if (!call) {
            pane.replaceChildren(T.h("div", { class: "empty-note", text: t("turnEmpty") }));
            return;
        }
        const sec = T.h("div", { class: "set-section" });
        const argRows = kvRows(call.args);
        const resRows = kvRows(call.result);
        const failed = call.result && typeof call.result === "object" && (call.result.error || call.result.ok === false);
        if (argRows.length) {
            sec.append(C.fieldLabel(t("dArgs")));
            const group = T.h("div", { class: "set-group" });
            for (const row of argRows) group.append(kvRow(row));
            sec.append(group);
        }
        if (resRows.length) {
            sec.append(C.fieldLabel(failed ? t("dResultFail") : t("dResult")));
            const group = T.h("div", { class: "set-group" });
            for (const row of resRows) group.append(kvRow(row, failed));
            sec.append(group);
        }
        if (!argRows.length && !resRows.length) sec.append(T.h("div", { class: "empty-note", text: "—" }));
        pane.replaceChildren(sec);
    }

    function toolScreen(arg, raw = false) {
        const parts = String(arg || "").split("/");
        if (parts.length !== 3) return null;
        const [uuid, turnIndex, callIndex] = parts;
        const ti = Number(turnIndex);
        const ci = Number(callIndex);
        if (!uuid || !Number.isInteger(ti) || ti < 0 || !Number.isInteger(ci) || ci < 0) return null;
        return {
            on: ON,
            gone: () => !state.chatByUuid(uuid),
            title: () => t("dTool"),
            build(body) {
                void renderToolDetail(body, uuid, ti, ci, raw);
            },
        };
    }

    function agentScreen(uuid) {
        const isNew = uuid === "new";
        return {
            on: ON,
            gone: () => !isNew && !agentByUuid(uuid),
            title: () => (isNew ? t("newAgent") : agentByUuid(uuid)?.name || t("agentInfo")),
            build(body, win) {
                const agent = isNew ? null : agentByUuid(uuid);
                const editor = C.agentEditor(
                    agent,
                    {
                        saveLabel: agent ? t("save") : t("create"),
                        onSaved(saved) {
                            if (!agent) {
                                openChat(win, saved?.uuid);
                                return;
                            }
                            T.toast.show("success", t("saved"));
                            win.rebuild();
                        },
                        onDeleted: () => void win.close({ force: true }),
                    },
                    win,
                );
                body.append(editor);
                T.windows.slot.dirty = editor.changed;
            },
        };
    }

    function newGroupScreen(preset) {
        const chosen = (preset || []).filter((uuid) => agentByUuid(uuid));
        return {
            title: () => t("groupNew"),
            build(body, win) {
                body.append(
                    T.h("div", { class: "set-section" }, [
                        T.h("div", { class: "set-desc", text: t("groupMembersDesc") }),
                        ...agentChecklist(
                            C.agentList().filter((a) => a.uuid),
                            chosen,
                        ),
                    ]),
                );
                C.headAction(t("next"), () => {
                    if (chosen.length < 2) {
                        T.toast.show("error", t("groupNeedTwo"));
                        return;
                    }
                    win.replace("i.group-name", { data: { members: chosen.slice() } });
                });
                T.windows.slot.dirty = () => chosen.length >= 2;
            },
        };
    }

    function groupNameScreen(data) {
        const members = data?.members;
        if (!members?.length) return null;
        return {
            title: () => t("groupNew"),
            build(body, win) {
                const sec = T.h("div", { class: "set-section" });
                const name = T.h("input", {
                    class: "input",
                    type: "text",
                    maxlength: "32",
                    placeholder: t("groupNamePh"),
                    "aria-label": t("groupName"),
                });
                sec.append(C.fieldOf(t("groupName"), name));
                const photo = C.avatarPicker({ isGroup: true, members, name: "" }, () => win.open(`photo:${win.id}`));
                win.photoPicker = photo;
                sec.append(photo.row);
                sec.append(C.fieldLabel(t("groupMemberCount", { n: members.length })));
                for (const uuid of members) {
                    const a = agentByUuid(uuid);
                    if (a) sec.append(agentRow(a));
                }
                body.append(sec);
                const create = C.headAction(t("create"), async () => {
                    const n = name.value.trim();
                    if (!n) {
                        name.focus();
                        return;
                    }
                    try {
                        let r = await T.api.createGroup({ name: n, members });
                        const groupId = r?.group?.id;
                        try {
                            r = (await photo.commit(groupId)) || r;
                        } catch (err) {
                            T.toast.show("error", T.api.errorText(err, t("avatarSaveFailed")));
                        }
                        state.applyAgents(r);
                        openChat(win, groupId);
                    } catch (err) {
                        T.toast.show("error", T.api.errorText(err, t("saveFailed")));
                    }
                });
                name.addEventListener("keydown", (e) => {
                    if (e.key === "Enter" && !e.isComposing && !create.disabled) create.click();
                });
                T.windows.slot.dirty = () => name.value.trim() !== "" || photo.value() !== "";
            },
        };
    }

    async function saveGroup(group, patch) {
        try {
            const r = await T.api.updateGroup(group.id, { name: group.name, members: group.members, ...patch });
            state.applyAgents(r);
            return true;
        } catch (err) {
            T.toast.show("error", T.api.errorText(err, t("saveFailed")));
            return false;
        }
    }

    async function removeMember(group, uuid) {
        if (group.members.length <= 2) {
            T.toast.show("error", t("groupNeedTwo"));
            return;
        }
        await saveGroup(group, { members: group.members.filter((m) => m !== uuid) });
    }

    async function deleteGroup(win, group) {
        if (!(await C.confirmDelete(group.name))) return;
        try {
            const r = await T.api.deleteGroup(group.id);
            state.applyAgents(r);
            const mine = (w) => w.id === `i.group:${group.id}` || w.id === `i.group-add:${group.id}`;
            if (state.state.currentId === group.id) closeAndGo(win, "/");
            T.windows.closeWhere(mine);
        } catch (err) {
            T.toast.show("error", T.api.errorText(err, t("saveFailed")));
        }
    }

    function groupScreen(id) {
        return {
            on: ON,
            gone: () => !groupById(id),
            title: () => t("groupInfo"),
            build(body, win) {
                const group = groupById(id);
                if (!group) return;
                const sec = T.h("div", { class: "set-section" });
                const form = T.h("div", { class: "agent-editor" });
                const name = T.h("input", { class: "input", type: "text", value: group.name, maxlength: "32", "aria-label": t("groupName") });
                form.append(C.labeledRow(t("groupName"), name));
                sec.append(form);
                const photo = C.avatarPicker(state.chatByUuid(id), () => win.open(`photo:${win.id}`));
                win.photoPicker = photo;
                sec.append(photo.row);
                const save = C.headAction(t("save"), async () => {
                    const n = name.value.trim();
                    if (!n) {
                        name.focus();
                        return;
                    }
                    if (n !== group.name && !(await saveGroup(group, { name: n }))) return;
                    try {
                        const r = await photo.commit(id);
                        if (r) state.applyAgents(r);
                    } catch (err) {
                        T.toast.show("error", T.api.errorText(err, t("avatarSaveFailed")));
                        return;
                    }
                    T.toast.show("success", t("saved"));
                    win.rebuild();
                });
                name.addEventListener("keydown", (e) => {
                    if (e.key === "Enter" && !e.isComposing && !save.disabled) save.click();
                });
                C.trackForm(form, photo.value);

                sec.append(C.fieldLabel(t("groupMemberCount", { n: group.members.length })));
                for (const uuid of group.members) {
                    const a = agentByUuid(uuid);
                    if (!a) continue;
                    const canRemove = group.members.length > 2;
                    sec.append(
                        agentRow(a, {
                            onclick: () => win.open(`i.agent:${uuid}`),
                            menu: canRemove
                                ? () => [{ label: t("groupRemoveMember"), danger: true, onSelect: () => removeMember(group, uuid) }]
                                : null,
                        }),
                    );
                }
                const others = C.agentList().filter((a) => a.uuid && !group.members.includes(a.uuid));
                if (others.length) sec.append(C.actionRow(t("groupAddMembers"), () => win.open(`i.group-add:${id}`), { icon: "plus" }));
                sec.append(T.h("div", { class: "set-desc", text: t("groupsDesc") }));
                sec.append(C.actionRow(t("groupDelete"), () => deleteGroup(win, group), { danger: true, own: true }));
                body.append(sec);
            },
        };
    }

    function addMembersScreen(id) {
        const chosen = [];
        return {
            on: ON,
            gone: () => !groupById(id),
            title: () => t("groupAddMembers"),
            build(body, win) {
                const group = groupById(id);
                if (!group) return;
                const others = C.agentList().filter((a) => a.uuid && !group.members.includes(a.uuid));
                for (let i = chosen.length - 1; i >= 0; i--) if (!others.some((a) => a.uuid === chosen[i])) chosen.splice(i, 1);
                body.append(T.h("div", { class: "set-section" }, agentChecklist(others, chosen)));
                C.headAction(t("add"), async () => {
                    if (!chosen.length) return;
                    if (await saveGroup(group, { members: [...group.members, ...chosen] })) {
                        chosen.length = 0;
                        void win.close({ force: true });
                    }
                });
                T.windows.slot.dirty = () => chosen.length > 0;
            },
        };
    }

    T.windows.define("i.agent", (arg) => (arg ? agentScreen(arg) : null));
    T.windows.define("i.group", (arg) => (arg ? groupScreen(arg) : null));
    T.windows.define("i.group-add", (arg) => (arg ? addMembersScreen(arg) : null));
    T.windows.define("i.group-new", (_arg, data) => newGroupScreen(data?.preset));
    T.windows.define("i.group-name", (_arg, data) => groupNameScreen(data));
    T.windows.define("i.activity", (arg) => (arg ? activityScreen(arg) : null));
    T.windows.define("i.turn", (arg) => (arg ? turnScreen(arg) : null));
    T.windows.define("i.turn-raw", (arg) => (arg ? turnScreen(arg, true) : null));
    T.windows.define("i.tool", (arg) => (arg ? toolScreen(arg) : null));
    T.windows.define("i.tool-raw", (arg) => (arg ? toolScreen(arg, true) : null));

    function openFor(chat) {
        if (!chat?.uuid) return;
        const id = chat.isGroup ? `i.group:${chat.uuid}` : `i.agent:${chat.uuid}`;
        const have = T.windows.get(id);
        if (have) void have.close();
        else T.windows.open(id);
    }

    function openActivity(chat) {
        if (!chat?.uuid) return;
        const id = `i.activity:${chat.uuid}`;
        const have = T.windows.get(id);
        if (have) void have.close();
        else T.windows.open(id);
    }

    const newAgent = () => void T.windows.open("i.agent:new");
    const newGroup = (preset) => void T.windows.open("i.group-new", { data: { preset } });

    function newMenuItems() {
        return [
            { label: t("newAgent"), icon: "person", defer: true, onSelect: newAgent },
            { label: t("groupNew"), icon: "users", defer: true, onSelect: () => newGroup() },
            { label: t("folderNew"), icon: "folder", defer: true, onSelect: () => T.settingsUI.open({ tab: "folders", folderNew: true }) },
        ];
    }

    T.chatInfo = { open: openFor, openActivity, newAgent, newGroup, newMenuItems };
})(window.Taby);
