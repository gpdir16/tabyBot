((T) => {
    "use strict";

    T.todosCtx ??= {};
    const C = T.todosCtx;
    const { state } = T;
    const t = (k, v) => T.i18n.t(k, v);

    C.loading = false;

    function isOpen() {
        return document.body.dataset.space === "todos";
    }

    function rebuild() {
        if (C.marking) return;
        if (isOpen()) C.build();
        else C.stale = true;
    }

    function items() {
        return state.state.todos || [];
    }

    function item(id) {
        return items().find((row) => row.id === id) || null;
    }

    function isJob(item) {
        return (item?.list || "user") !== "user";
    }

    function secKeyOf(item) {
        if (isJob(item)) return "jobs";
        return item?.assigneeId ? "agent" : "user";
    }

    function suggestions() {
        return state.state.todoSuggestions || [];
    }

    function humanErr(err) {
        const code = typeof err?.payload === "string" ? err.payload : err?.payload?.error;
        const map = {
            title_required: "todosNoTitle",
            not_found: "todosErrGone",
            target_missing: "todosErrTargetGone",
            target_required: "todosErrTargetGone",
            offer_not_found: "todosErrNoOffer",
            too_many: "todosErrTooMany",
            agent_not_found: "todosErrNoAgent",
            "already running": "todosErrRunning",
            "scheduler not ready": "todosErrNotReady",
            not_open: "todosErrNotOpen",
            not_done: "todosErrNotDone",
            invalid_status: "todosErrGone",
            not_assigned: "todosErrNoAssignee",
            schedule_required: "todosErrNeedSchedule",
            not_a_user_todo: "todosErrGone",
            too_many_suggestions: "todosErrTooManySug",
            internal_error: "todosErrInternal",
            invalid_json: "todosErrBadReq",
            conflict: "todosErrConflict",
        };
        if (code && map[code]) return t(map[code]);
        if (typeof code !== "string") return T.api.errorText(err, t("errorPrefix"));
        if (code.startsWith("invalid cron") || code.startsWith("cron never fires")) return t("todosErrCron");
        if (code === "at must be in the future") return t("todosErrPast");
        if (code.startsWith("at must be")) return t("todosErrAt");
        if (code.startsWith("invalid timezone")) return t("todosErrTz");
        if (
            code.startsWith("Provide exactly one") ||
            code.startsWith("invalid datetime") ||
            code.startsWith("at requires") ||
            code.startsWith("interval") ||
            code.startsWith("kind ")
        )
            return t("todosErrSchedule");
        return T.api.errorText(err, t("errorPrefix"));
    }

    async function refresh() {
        C.loading = true;
        let ok = false;
        try {
            await state.fetchTodos();
            ok = true;
        } catch (err) {
            T.toast.show("error", humanErr(err));
        } finally {
            C.loading = false;
            rebuild();
        }
        return ok;
    }

    async function addFromComposer(title, assigneeId) {
        const text = String(title || "").trim();
        if (!text) return false;
        if (!text) return false;
        if (state.state.settings?.userTodosEnabled === false) {
            T.toast.show("error", t("userTodosDisabled"));
            return false;
        }
        try {
            const r = await T.api.createTodo({ title: text, timezone: C.serverTz(), assigneeId: assigneeId || undefined });
            C.scrollToRow = { id: r?.item?.id || "", until: Date.now() + 900 };
            await refresh();
            const bot = assigneeId ? (state.state.bots || []).find((b) => b.id === assigneeId) : null;
            T.toast.show("info", bot ? t("todosAssignedTo", { name: bot.name }) : t("todosAdded"));
            return true;
        } catch (err) {
            T.toast.show("error", humanErr(err));
            return false;
        }
    }

    async function toggle(item, on) {
        const ed = C.eds.get(item.id);
        if (ed?.draft && !(await C.commitDraft(ed))) {
            C.redraw();
            return;
        }
        await C.lock();
        try {
            const cur = C.item(item.id);
            if (!cur || !!(cur.status === "done" || cur.periodDone) === !!on) return;
            if (on) await T.api.completeTodo(item.id);
            else await T.api.reopenTodo(item.id);
            if (on) {
                const recurring = item.kind === "every" || item.kind === "cron";
                if (recurring) {
                    T.toast.show("info", t("todosPeriodDone"));
                } else {
                    C.doneOpen[secKeyOf(item)] = true;
                    T.toast.show("info", t("todosMovedDone"));
                }
            } else {
                T.toast.show("info", t("todosReopened"));
            }
            await refresh();
        } catch (err) {
            T.toast.show("error", humanErr(err));
            C.redraw();
        } finally {
            C.unlock();
        }
    }

    C.dispatching = new Set();
    C.isOpen = isOpen;
    C.rebuild = rebuild;
    C.items = items;
    C.item = item;
    C.isJob = isJob;
    C.suggestions = suggestions;
    C.humanErr = humanErr;
    C.refresh = refresh;
    C.addFromComposer = addFromComposer;
    C.toggle = toggle;
})(window.Taby);
