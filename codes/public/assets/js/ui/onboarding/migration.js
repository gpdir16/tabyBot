((T) => {
    "use strict";

    T.onboardingCtx ??= {};
    const C = T.onboardingCtx;
    const t = (k, v) => T.i18n.t(k, v);
    const page = document.getElementById("onboardingPage");

    let active = false;
    let state = null;
    let busy = false;
    let pollTimer = 0;
    let pollBusy = false;

    function stopPolling() {
        if (pollTimer) clearInterval(pollTimer);
        pollTimer = 0;
    }

    function complete() {
        stopPolling();
        active = false;
        T.onboarding.dismiss();
        T.app?.retryBoot?.();
    }

    function render() {
        if (!active) return;
        const running = Array.isArray(state.running) && state.running.length > 0;
        const failed = Array.isArray(state.errors) && state.errors.length > 0;
        const statusKey = running ? "migrationWaiting" : failed ? "migrationTaskFailed" : state.pending ? "migrationPending" : "";
        const button = T.h("button", {
            class: "btn primary",
            type: "submit",
            disabled: busy,
            text: busy ? t("loading") : state.pending ? t("retry") : t("migrationStart"),
        });
        const form = T.h(
            "form",
            {
                class: "onb-auth",
                novalidate: true,
                onsubmit(e) {
                    e.preventDefault();
                    apply();
                },
            },
            [
                T.h("h1", { id: "onbTitle", class: "onb-title", text: t("migrationTitle") }),
                T.h("p", { class: "onb-desc", text: t("migrationDesc") }),
                statusKey ? T.h("p", { class: "onb-desc", text: t(statusKey) }) : null,
                state.error ? T.h("p", { class: "onb-error", role: "alert", text: state.error }) : null,
                running ? null : button,
            ],
        );
        page.replaceChildren(T.h("div", { class: "onb-wrap" }, [form]));
    }

    function startPolling() {
        stopPolling();
        pollTimer = setInterval(async () => {
            if (!active || pollBusy) return;
            pollBusy = true;
            try {
                const next = await T.api.migrationState();
                if (!active) return;
                if (!next?.needsMigration || !Array.isArray(next.system) || !next.system.length) {
                    complete();
                    return;
                }
                state = { ...state, ...next, error: "", pending: false };
                if (Array.isArray(state.running) && state.running.length) {
                    render();
                    return;
                }
                stopPolling();
                busy = false;
                state.pending = true;
                render();
            } catch (err) {
                if (!active) return;
                stopPolling();
                busy = false;
                state.error = T.api.errorText(err, t("migrationFailed"));
                render();
            } finally {
                pollBusy = false;
            }
        }, 1000);
    }

    async function apply() {
        if (busy || !active || (Array.isArray(state.running) && state.running.length)) return;
        busy = true;
        state.error = "";
        state.pending = false;
        render();
        try {
            const result = await T.api.migrationApply();
            if (!active) return;
            busy = false;
            state = { ...state, ...result, error: "", pending: false };
            if (!state.needsMigration || !Array.isArray(state.systemPending) || !state.systemPending.length) {
                complete();
                return;
            }
            if (Array.isArray(state.running) && state.running.length) {
                render();
                startPolling();
                return;
            }
            state.pending = true;
            render();
        } catch (err) {
            if (!active) return;
            busy = false;
            state.error = T.api.errorText(err, t("migrationFailed"));
            render();
        }
    }

    function showMigration(initial) {
        stopPolling();
        state = { ...(initial || {}), error: "", pending: false };
        busy = false;
        active = true;
        C.visible = true;
        page.hidden = false;
        render();
        page.focus({ preventScroll: true });
        if (Array.isArray(state.running) && state.running.length) startPolling();
    }

    T.i18n.onChange(() => {
        if (active) render();
    });

    T.onboarding.showMigration = showMigration;
})(window.Taby);
