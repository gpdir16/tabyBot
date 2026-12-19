((T) => {
    "use strict";

    T.settingsCtx ??= {};
    const C = T.settingsCtx;
    const t = (k, v) => T.i18n.t(k, v);

    function buildMigration(body) {
        const root = T.h("div", { class: "set-section" });
        body.append(root);
        let state = null;
        let failed = false;
        let busy = false;
        let timer = 0;

        function stopPolling() {
            if (timer) clearInterval(timer);
            timer = 0;
        }

        function merge(next) {
            if (!next) return;
            state = { ...(state || {}), ...next };
        }

        function schedulePolling() {
            if (timer || !state?.running?.length) return;
            timer = setInterval(async () => {
                if (!root.isConnected) {
                    stopPolling();
                    return;
                }
                if (busy) return;
                try {
                    const next = await T.api.migrationState();
                    if (!root.isConnected) {
                        stopPolling();
                        return;
                    }
                    merge(next);
                    if (!state.running?.length) stopPolling();
                    render();
                } catch {
                    stopPolling();
                    failed = true;
                    render();
                }
            }, 1000);
        }

        async function load() {
            failed = false;
            try {
                merge(await T.api.migrationState());
            } catch {
                failed = true;
            }
            if (!root.isConnected) return;
            render();
            schedulePolling();
        }

        async function start() {
            if (busy || state?.running?.length) return;
            busy = true;
            render();
            try {
                const result = await T.api.migrationApply();
                if (!root.isConnected) return;
                const next = { ...(result || {}) };
                if (Array.isArray(next.systemPending)) next.system = next.systemPending;
                if (Array.isArray(next.agentPending)) next.agents = next.agentPending;
                merge(next);
                if (!state.needsMigration) stopPolling();
                else schedulePolling();
            } catch (err) {
                T.toast.show("error", T.api.errorText(err, t("migrationFailed")));
            } finally {
                busy = false;
                if (root.isConnected) {
                    render();
                    schedulePolling();
                }
            }
        }

        function statusRows(errors, running) {
            const rows = [];
            if (Array.isArray(state.system) && state.system.length) {
                rows.push(C.valueRow(t("migrationSystemFiles"), String(state.system.length)));
            }
            if (Array.isArray(state.agents) && state.agents.length) {
                rows.push(C.valueRow(t("migrationAgentWorkspaces"), state.agents.map((item) => item.agentId).join(", ")));
            }
            if (running) rows.push(C.valueRow(t("migrationStatus"), t("migrationMoving")));
            else if (errors.length) rows.push(C.valueRow(t("migrationStatus"), t("migrationFailure")));
            return rows;
        }

        function appendConfigNotice() {
            if (!state.configIssue) return;
            root.append(T.h("div", { class: "set-desc", text: t("migrationConfigNeeded") }));
            root.append(C.actionRow(t("migrationOpenAISettings"), () => T.settingsUI.open({ tab: "model" }), { own: true }));
        }

        function appendStartAction(errors, running) {
            if (running || state.configIssue) return;
            const group = C.actionRow(errors.length ? t("retry") : t("migrationStart"), () => void start(), { own: true });
            if (busy) group.row.disabled = true;
            root.append(group);
        }

        function render() {
            root.replaceChildren();
            if (failed) {
                root.append(T.h("div", { class: "set-desc", text: t("offlineNote") }));
                root.append(C.actionRow(t("retry"), () => void load(), { own: true }));
                return;
            }
            if (!state) {
                root.append(T.h("div", { class: "set-desc", text: t("loading") }));
                return;
            }
            T.migrationNotice?.apply?.(state);
            if (!state.needsMigration) {
                root.append(T.h("div", { class: "set-desc", text: t("migrationNothing") }));
                return;
            }
            const running = Boolean(state.running?.length);
            const errors = Array.isArray(state.errors) ? state.errors : [];
            root.append(C.fieldLabel(t("migrationTitle")));
            const rows = statusRows(errors, running);
            if (rows.length) root.append(T.h("div", { class: "set-group" }, rows));
            root.append(T.h("div", { class: "set-desc", text: t("migrationDesc") }));
            appendConfigNotice();
            if (errors.length) root.append(T.h("div", { class: "set-desc", text: t("migrationTaskFailed") }));
            appendStartAction(errors, running);
        }

        void load();
    }

    C.defineTab("migration", { on: ["migration", "settings"], build: buildMigration });
})(window.Taby);
