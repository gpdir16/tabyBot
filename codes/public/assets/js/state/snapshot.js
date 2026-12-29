/* tabyBot 웹 클라이언트: 즉시 표시용 로컬 스냅샷과 T.state 공개 인터페이스. */
((T) => {
    "use strict";

    T.stateCtx ??= {};
    const C = T.stateCtx;

    /* ── 스냅샷(즉시 표시용 로컬 캐시) ───────────────────────── */
    const SNAP_KEY = "tabybot.snapshot.v1";

    const SNAP_TURNS_KEY = "tabybot.snapshot.turns.v3";
    const SNAP_TURNS_OLD_KEY = "tabybot.snapshot.turns.v2";

    const SNAP_TURNS_MAX = 40;
    const SNAP_TURNS_MAX_CONVS = 4;
    const SNAP_TURNS_MAX_CHARS = 600_000;

    let snapTimer = 0;

    function putSnapshot(key, value, sync) {
        if (sync || !T.secureStorage?.setItemAsync) {
            localStorage.setItem(key, value);
            return;
        }
        void T.secureStorage.setItemAsync(key, value);
    }

    function writeSnapshot(sync = false) {
        snapTimer = 0;
        if (C.state.offline || !C.state.bootstrap) return;
        if (C.state.account?.hasAccount && !T.api.getToken()) return;
        try {
            putSnapshot(
                SNAP_KEY,
                JSON.stringify({
                    bootstrap: C.state.bootstrap,
                    settings: C.state.settings,
                    agents: C.state.bots,
                    folders: C.state.folders,
                    groups: C.state.groups,
                    conversations: C.state.conversations,
                    todos: { items: C.state.todos, suggestions: C.state.todoSuggestions },
                }),
                sync,
            );
            const conversations = {};
            const ids = C.state.currentId ? [C.state.currentId, ...C.state.convs.keys()] : [...C.state.convs.keys()];
            let chars = 0;
            let skippedOldWindow = false;
            for (const id of new Set(ids)) {
                if (Object.keys(conversations).length >= SNAP_TURNS_MAX_CONVS) break;
                const c = C.state.convs.get(id);
                if (!c?.loaded || !c.turns?.length) continue;
                if (c.turnsNewer > 0) {
                    skippedOldWindow = true;
                    continue;
                }
                const entry = { turns: c.turns.slice(-SNAP_TURNS_MAX), newer: 0, hasOlder: c.hasOlder === true, etag: c.etag || "" };
                const size = JSON.stringify(entry).length;
                if (size > SNAP_TURNS_MAX_CHARS || chars + size > SNAP_TURNS_MAX_CHARS) continue;
                conversations[id] = entry;
                chars += size;
            }
            if (Object.keys(conversations).length) putSnapshot(SNAP_TURNS_KEY, JSON.stringify({ version: 3, conversations }), sync);
            else if (!skippedOldWindow) localStorage.removeItem(SNAP_TURNS_KEY);
            localStorage.removeItem(SNAP_TURNS_OLD_KEY);
            localStorage.removeItem("tabybot.snapshot.turns.v1");
        } catch (_) {
            /* 용량 초과/스토리지 차단: 스냅샷 없이 동작한다 */
        }
    }

    function scheduleSnapshot() {
        if (snapTimer) return;
        snapTimer = setTimeout(writeSnapshot, 15_000);
    }

    function clearSnapshot() {
        clearTimeout(snapTimer);
        snapTimer = 0;
        try {
            localStorage.removeItem(SNAP_KEY);
            localStorage.removeItem(SNAP_TURNS_KEY);
            localStorage.removeItem(SNAP_TURNS_OLD_KEY);
        } catch {
            // 저장소를 쓸 수 없는 환경(사생활 보호 모드 등)에서는 저장하지 않고 넘어간다
        }
        void T.turnPages?.clearAll?.();
    }

    function readStoredSnapshot() {
        try {
            return {
                snap: JSON.parse(localStorage.getItem(SNAP_KEY) || "null"),
                cached: JSON.parse(localStorage.getItem(SNAP_TURNS_KEY) || localStorage.getItem(SNAP_TURNS_OLD_KEY) || "null"),
            };
        } catch (_) {
            return null;
        }
    }

    function cachedTurnEntries(cached) {
        if ((cached?.version === 3 || cached?.version === 2) && cached.conversations && typeof cached.conversations === "object") {
            return Object.entries(cached.conversations);
        }
        return cached?.id && Array.isArray(cached.turns) ? [[cached.id, { turns: cached.turns }]] : [];
    }

    function restoreConversationTurns(id, raw) {
        const turns = Array.isArray(raw) ? raw : raw?.turns;
        const newer = Array.isArray(raw) ? 0 : Number(raw?.newer) || 0;
        if (!Array.isArray(turns) || !turns.length || newer > 0 || !C.chatByUuid(id)) return;
        const c = C.conv(id);
        c.turns = turns;
        c.turnsSig = JSON.stringify({ newer: 0, turns });
        c.loaded = true;
        c.windowed = true;
        c.turnsNewer = 0;
        c.hasOlder = !Array.isArray(raw) && raw?.hasOlder === true;
        if (!Array.isArray(raw) && raw?.hasOlder === undefined && turns.length >= SNAP_TURNS_MAX) c.hasOlder = true;
        c.windowReplaced = false;
        c.latestKey = turns.length ? C.turnKeyOf(turns[turns.length - 1]) : "";
        c.newerGap = false;
        c.turnStart = 0;
        c.etag = Array.isArray(raw) ? "" : raw?.etag || "";
        c.fetchedAt = 0;
    }

    function restoreSnapshot() {
        const stored = readStoredSnapshot();
        if (!stored) return false;
        const { snap, cached } = stored;
        if (!snap?.bootstrap || !Array.isArray(snap.agents) || !snap.agents.length) return false;
        C.state.bootstrap = snap.bootstrap;
        C.emit("bootstrap");
        if (snap.settings) C.setSettings(snap.settings);
        C.applyAgents({ agents: snap.agents, folders: snap.folders, groups: snap.groups });
        const conversations = Array.isArray(snap.conversations) ? snap.conversations : [];
        C.replaceConversations(conversations.map(({ running: _running, runningAutomated: _automated, ...meta }) => meta));
        if (snap.todos) C.setTodos(snap.todos);
        for (const [id, raw] of cachedTurnEntries(cached)) restoreConversationTurns(id, raw);
        C.state.offline = false;
        return true;
    }

    for (const topic of ["bots", "folders", "conversations", "settings", "turns", "current", "todos"]) C.on(topic, scheduleSnapshot);

    document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "hidden" && snapTimer) {
            clearTimeout(snapTimer);
            snapTimer = 0;
            writeSnapshot();
        }
    });
    window.addEventListener("pagehide", () => {
        if (snapTimer) {
            clearTimeout(snapTimer);
            writeSnapshot(true);
        }
    });

    T.state = {
        state: C.state,
        on: C.on,
        emit: C.emit,
        mostRecentBot: C.mostRecentBot,
        restoreSnapshot,
        clearSnapshot,
        conv: C.conv,
        currentConv: C.currentConv,
        setCurrent: C.setCurrent,
        setTodos: C.setTodos,
        todosTicket: C.todosTicket,
        applyTodos: C.applyTodos,
        fetchTodos: C.fetchTodos,
        setCurrentTodo: C.setCurrentTodo,
        upsertMeta: C.upsertMeta,
        replaceConversations: C.replaceConversations,
        setBots: C.setBots,
        setFolders: C.setFolders,
        applyAgents: C.applyAgents,
        botByUuid: C.botByUuid,
        currentBot: C.currentBot,
        chats: C.chats,
        groupMembers: C.groupMembers,
        chatByUuid: C.chatByUuid,
        currentChat: C.currentChat,
        applySpeaker: C.applySpeaker,
        applyStatus: C.applyStatus,
        applyDelta: C.applyDelta,
        applySay: C.applySay,
        applyTool: C.applyTool,
        applyToolProgress: C.applyToolProgress,
        applyProgress: C.applyProgress,
        applyLiveSeq: C.applyLiveSeq,
        applyAsk: C.applyAsk,
        applyAskResolved: C.applyAskResolved,
        applyUserMessage: C.applyUserMessage,
        applyPendingChanged: C.applyPendingChanged,
        applyPendingDelivered: C.applyPendingDelivered,
        applyTurnDone: C.applyTurnDone,
        refreshTurns: C.refreshTurns,
        loadOlderTurns: C.loadOlderTurns,
        loadNewerTurns: C.loadNewerTurns,
        loadAroundTurns: C.loadAroundTurns,
        loadLatestWindow: C.loadLatestWindow,
        startOlderPrefetch: C.startOlderPrefetch,
        touchTurns: C.touchTurns,
        normalizeTurn: C.normalizeTurn,
        setSettings: C.setSettings,
        mergeSettingsLocal: C.mergeSettingsLocal,
        setConn: C.setConn,
    };
})(window.Taby);
