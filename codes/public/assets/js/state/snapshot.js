/* tabyBot 웹 클라이언트: 즉시 표시용 로컬 스냅샷과 T.state 공개 인터페이스. */
((T) => {
    "use strict";

    T.stateCtx ??= {};
    const C = T.stateCtx;

    /* ── 스냅샷(즉시 표시용 로컬 캐시) ───────────────────────── */
    // 마지막으로 본 목록/설정/현재 대화를 localStorage에 남겨, 다음 실행 때
    // 네트워크 응답을 기다리지 않고 바로 그린다. 서버 응답이 오면 그대로 덮는다(정본은 서버).
    const SNAP_KEY = "tabybot.snapshot.v1";

    const SNAP_TURNS_KEY = "tabybot.snapshot.turns.v3";
    const SNAP_TURNS_OLD_KEY = "tabybot.snapshot.turns.v2";

    // 대화별 최근 턴만 저장한다. 다음 실행에서 서버 응답을 기다리지 않고 바로 그린다.
    // 구간 API가 최근 40턴을 주므로 그 창을 그대로 저장해야 ETag 304도 다시 쓸 수 있다.
    // 저장은 동기 localStorage라, 아이폰에서 멈춤이 느껴지지 않게 개수와 용량을 작게 잡는다.
    const SNAP_TURNS_MAX = 40;
    const SNAP_TURNS_MAX_CONVS = 4;
    const SNAP_TURNS_MAX_CHARS = 600_000;

    let snapTimer = 0;

    function writeSnapshot() {
        snapTimer = 0;
        if (C.state.offline || !C.state.bootstrap) return;
        // 계정이 있는데 세션이 없으면(로그아웃 직후) 다시 쓰지 않는다.
        if (C.state.account?.hasAccount && !T.api.getToken()) return;
        try {
            localStorage.setItem(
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
            );
            // 현재 대화를 먼저, 그다음 이미 불러온 대화를 최근 것부터 저장한다.
            const conversations = {};
            const ids = C.state.currentId ? [C.state.currentId, ...C.state.convs.keys()] : [...C.state.convs.keys()];
            let chars = 0;
            let skippedOldWindow = false;
            for (const id of new Set(ids)) {
                if (Object.keys(conversations).length >= SNAP_TURNS_MAX_CONVS) break;
                const c = C.state.convs.get(id);
                if (!c?.loaded || !c.turns?.length) continue;
                // 예전 구간을 보고 있던 창은 최신 화면이 아니다. 다음 실행에서 그대로 띄우면
                // 오래된 메시지를 최신으로 오해하므로 저장하지 않는다.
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
            if (Object.keys(conversations).length) localStorage.setItem(SNAP_TURNS_KEY, JSON.stringify({ version: 3, conversations }));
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

    // 저장된 스냅샷을 상태에 반영한다. 반영했으면 true.
    function restoreSnapshot() {
        let snap = null;
        let cached = null;
        try {
            snap = JSON.parse(localStorage.getItem(SNAP_KEY) || "null");
            cached = JSON.parse(localStorage.getItem(SNAP_TURNS_KEY) || localStorage.getItem(SNAP_TURNS_OLD_KEY) || "null");
        } catch (_) {
            return false;
        }
        if (!snap?.bootstrap || !Array.isArray(snap.agents) || !snap.agents.length) return false;
        C.state.bootstrap = snap.bootstrap;
        C.emit("bootstrap");
        if (snap.settings) C.setSettings(snap.settings);
        C.applyAgents({ agents: snap.agents, folders: snap.folders, groups: snap.groups });
        // 실행 상태는 지난번 것이다. 그대로 믿으면 끝난 턴의 진행 표시가 되살아난다. 서버 응답으로만 붙인다.
        const conversations = Array.isArray(snap.conversations) ? snap.conversations : [];
        C.replaceConversations(conversations.map(({ running: _running, runningAutomated: _automated, ...meta }) => meta));
        if (snap.todos) C.setTodos(snap.todos);
        const entries =
            (cached?.version === 3 || cached?.version === 2) && cached.conversations && typeof cached.conversations === "object"
                ? Object.entries(cached.conversations)
                : cached?.id && Array.isArray(cached.turns)
                  ? [[cached.id, { turns: cached.turns }]]
                  : [];
        for (const [id, raw] of entries) {
            const turns = Array.isArray(raw) ? raw : raw?.turns;
            const newer = Array.isArray(raw) ? 0 : Number(raw?.newer) || 0;
            if (!Array.isArray(turns) || !turns.length || newer > 0 || !C.chatByUuid(id)) continue;
            const c = C.conv(id);
            c.turns = turns;
            c.turnsSig = JSON.stringify({ newer: 0, turns });
            c.loaded = true;
            c.windowed = true;
            c.turnsNewer = 0;
            c.hasOlder = !Array.isArray(raw) && raw?.hasOlder === true;
            // 예전 v3 스냅샷에는 hasOlder가 없다. 40턴을 꽉 채웠으면 더 있을 수 있으니
            // 일단 있다고 보고, 서버가 빈 구간을 주면 그때 false가 된다.
            if (!Array.isArray(raw) && raw?.hasOlder === undefined && turns.length >= SNAP_TURNS_MAX) c.hasOlder = true;
            c.windowReplaced = false;
            c.latestKey = turns.length ? C.turnKeyOf(turns[turns.length - 1]) : "";
            c.newerGap = false;
            c.turnStart = 0;
            c.etag = Array.isArray(raw) ? "" : raw?.etag || "";
            c.fetchedAt = 0; // 열 때 서버 정본으로 재검증하되, 화면은 로컬로 먼저 그린다
        }
        return true;
    }

    for (const topic of ["bots", "folders", "conversations", "settings", "turns", "current", "todos"]) C.on(topic, scheduleSnapshot);

    // 탭을 닫거나 백그라운드로 보낼 때 대기 중인 스냅샷을 놓치지 않는다.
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
            writeSnapshot();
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
        prefetchStats: C.prefetchStats,
        touchTurns: C.touchTurns,
        normalizeTurn: C.normalizeTurn,
        setSettings: C.setSettings,
        mergeSettingsLocal: C.mergeSettingsLocal,
        setConn: C.setConn,
    };
})(window.Taby);
