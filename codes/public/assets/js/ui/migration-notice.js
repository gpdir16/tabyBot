((T) => {
    "use strict";

    const banner = document.getElementById("migrationBanner");
    const main = document.getElementById("main");
    const t = (k) => T.i18n.t(k);
    let last = null;
    let pollTimer = 0;
    let polling = false;

    function labelOf(state) {
        if (state.running?.length) return t("migrationNoticeRunning");
        if (state.errors?.length) return t("migrationNoticeFailed");
        if (state.configIssue) return t("migrationNoticeConfig");
        return t("migrationNotice");
    }

    function stopPolling() {
        if (pollTimer) clearInterval(pollTimer);
        pollTimer = 0;
    }

    async function refresh() {
        if (polling) return;
        polling = true;
        try {
            apply(await T.api.migrationState());
        } catch {
            // 다음 기회에 다시 확인한다
        } finally {
            polling = false;
        }
    }

    function startPolling() {
        if (pollTimer) return;
        pollTimer = setInterval(refresh, 1500);
    }

    function needed() {
        return Boolean(last?.needsMigration);
    }

    function syncSettingsTab() {
        const visible = needed();
        for (const el of document.querySelectorAll('[data-settings-tab="migration"]')) el.hidden = !visible;
        if (visible) return;
        const open = T.windows?.list?.().some((win) => win.kind === "s.migration");
        if (!open) return;
        void T.windows.close("s.migration", { force: true, instant: true });
        if (T.spaces?.space?.() === "settings") T.settingsUI?.open?.({ tab: "general" });
    }

    function apply(state) {
        last = state;
        syncSettingsTab();
        if (!banner) return;
        const visible = Boolean(state?.needsMigration);
        banner.hidden = !visible;
        main?.classList.toggle("has-mig-banner", visible);
        T.spaces?.setBadge?.("settings", visible);
        if (!visible) {
            stopPolling();
            return;
        }
        if (state.running?.length) startPolling();
        else stopPolling();
        const label = labelOf(state);
        const action = t("migrationNoticeAction");
        banner.replaceChildren(
            T.icon("workspace"),
            T.h("span", { class: "mig-banner-text", text: label }),
            T.h("span", { class: "mig-banner-action", text: action }),
        );
        banner.setAttribute("aria-label", `${label}. ${action}`);
    }

    banner?.addEventListener("click", () => T.settingsUI?.open?.({ tab: "migration" }));
    T.i18n.onChange(() => {
        if (last) apply(last);
    });
    document.addEventListener("visibilitychange", () => {
        if (!document.hidden && last?.needsMigration) void refresh();
    });
    window.addEventListener("focus", () => {
        if (last?.needsMigration) void refresh();
    });

    T.migrationNotice = { apply, refresh, needed };
})(window.Taby);
