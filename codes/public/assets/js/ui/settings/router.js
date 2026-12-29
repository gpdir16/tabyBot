/* tabyBot 웹 클라이언트: 설정 창 열기와 서버 저장. */
((T) => {
    "use strict";

    T.settingsCtx ??= {};
    const C = T.settingsCtx;
    const { state } = T;
    const t = (k, v) => T.i18n.t(k, v);

    let putChain = Promise.resolve();

    const TABS = [
        "local",
        "general",
        "migration",
        "generation",
        "storage",
        "folders",
        "notices",
        "model",
        "account",
        "efficiency",
        "selfimprovement",
        "skills",
        "mcp",
        "secrets",
    ];

    function isSettingsWin(win) {
        return win.kind === "s" || win.kind.startsWith("s.");
    }

    function idFor(o) {
        if (o.agentId) return `s.agent:${o.agentId === "__new__" ? "new" : o.agentId}`;
        if (o.tab === "folders" && o.folderNew) return `s.folder:new${o.folderChat ? `.${o.folderChat}` : ""}`;
        if (o.tab === "folders" && o.folderId) return `s.folder:${o.folderId}`;
        if (TABS.includes(o.tab)) return `s.${o.tab}`;
        return "s";
    }

    function legacyIds(pathname) {
        const path = pathname || "";
        if (/^\/s\/?$/.test(path)) return ["s"];
        const m = /^\/s\/([a-z]+)(?:\/([^/]+))?\/?$/.exec(path);
        if (!m) return null;
        if (m[1] === "groups") return ["s"];
        if (m[1] === "agents") {
            if (!m[2]) return ["s"];
            let id = m[2];
            try {
                id = decodeURIComponent(id);
            } catch {
                return ["s"];
            }
            return ["s", `s.agent:${id}`];
        }
        const tab = m[1] === "provider" ? "model" : m[1] === "browser" ? "storage" : m[1];
        if (!TABS.includes(tab)) return null;
        return ["s", `s.${tab}`];
    }

    /* ── 낙관적 PUT ─────────────────────────────────────────── */
    async function refreshBots() {
        try {
            const r = await T.api.agents();
            state.applyAgents(r);
        } catch {
            // 실패해도 다음 이벤트나 재접속 때 다시 받는다
        }
    }

    function put(patch) {
        const run = async () => {
            const prev = state.state.settings;
            const localPatch = patch && patch.provider && patch.provider.apiKey !== undefined ? { ...patch, provider: { ...patch.provider } } : patch;
            if (localPatch?.provider && localPatch.provider.apiKey !== undefined) {
                delete localPatch.provider.apiKey;
                localPatch.provider.apiKeySet = true;
            }
            state.mergeSettingsLocal(localPatch);
            try {
                const s = await T.api.putSettings(patch);
                if (s) state.setSettings(s);
                return true;
            } catch (err) {
                if (prev) state.setSettings(prev);
                T.toast.show("error", T.api.errorText(err, t("saveFailed")));
                return false;
            }
        };
        const result = putChain.then(run, run);
        putChain = result.catch(() => {
            /* 앞선 저장의 실패가 뒤따르는 저장을 막지 않도록 체인을 이어 간다 */
        });
        return result;
    }

    function agentList() {
        const s = state.state.settings;
        return state.state.bots?.length ? state.state.bots : s?.agents || [];
    }

    function firstAgentId() {
        return agentList()[0]?.id || null;
    }

    /* ── 전역 바인딩 ────────────────────────────────────────── */
    function init() {
        state.on("oauth_done", (p) => {
            C.cliLoginPending = null;
            C.oauthPending = null;
            C.stopOauthPoll();
            void T.api
                .getSettings()
                .then((s) => {
                    if (s) state.setSettings(s);
                })
                .catch(() => {
                    /* 실패해도 다음 설정 이벤트에서 다시 받는다 */
                });
            T.notices.alert({ text: p.ok ? t("oauthSuccess") : `${t("errorPrefix")}: ${p.detail || t("oauthFailed")}` });
            C.forgetModelLists();
            T.windows.refresh((w) => w.kind === "s.model" || w.kind === "s.profile");
        });
    }

    function openList() {
        if (T.windows.count("settings")) return;
        const ids = legacyIds(location.pathname) || ["s"];
        let from = null;
        for (const id of ids) from = T.windows.open(id, { from, anim: false }) || from;
        T.util.replaceUrl("/s");
    }

    function openSettings(opt) {
        const o = typeof opt === "object" && opt ? opt : { tab: opt };
        T.spaces.go("settings");
        if (o.tab || o.agentId || o.folderId || o.folderNew) T.windows.open(idFor(o), { from: o.from });
    }

    T.settingsUI = {
        init,
        open: openSettings,
        openList,
        isOpen: () => T.spaces?.space?.() === "settings",
        legacyIds,
        oauthSection: (...args) => C.oauthSection(...args),
        cliLoginSection: (...args) => C.cliLoginSection(...args),
        secretInput: (...args) => C.secretInput(...args),
        resetOauth: () => {
            C.oauthPending = null;
            C.cliLoginPending = null;
        },
    };

    C.isSettingsWin = isSettingsWin;
    C.refreshBots = refreshBots;
    C.put = put;
    C.agentList = agentList;
    C.firstAgentId = firstAgentId;
})(window.Taby);
