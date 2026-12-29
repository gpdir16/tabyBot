((T) => {
    "use strict";

    const { state, api } = T;

    let es = null;
    let ctrl = null;
    let timer = null;
    let stopped = true;
    let backoff = 1000;
    let usingFetch = false;
    let refreshTimer = null;
    let fallbackTimer = null;
    let polling = false;
    let pollCursor = 0;
    let generation = 0;
    const handledSeqs = new Set();
    let receivedEvent = false;

    function quietly(fn) {
        try {
            fn();
        } catch {
            // 이미 닫혔거나 정리된 대상이면 무시한다
        }
    }

    function chatTitle(conversationId, speaker) {
        const chat = conversationId ? state.chatByUuid(conversationId) : null;
        const who = speaker ? state.botByUuid(speaker)?.name : null;
        if (chat?.isGroup && who) return `${who} (${chat.name})`;
        return chat?.name || null;
    }

    function notifyIncoming(conversationId, body, tag, url, speaker) {
        if (!T.notifications) return;
        const title = chatTitle(conversationId, speaker) || "tabyBot";
        T.notifications.show(title, body, tag, url || (conversationId ? `/a/${conversationId}` : ""));
    }

    const FRESH_LOAD_GAP_MS = 15000;

    async function replayGap(since, retried, recentMs) {
        try {
            const r = await api.eventsPoll(since, recentMs);
            for (const ev of r?.events || []) {
                if (ev?.type === "hello") continue;
                handle(ev, true);
            }
            if (r?.gap) {
                handledSeqs.clear();
                HANDLERS.hello();
            }
        } catch (_) {
            if (!retried) setTimeout(() => void replayGap(since, true, recentMs), 2000);
        }
    }

    const GAP_SAFE_TYPES = new Set(["todo_due", "todos_changed", "conversations_changed", "notices_changed", "turns_changed", "hello"]);

    const REPLAY_AS_REFRESH = new Set(["user_message", "turn_done", "pending_changed", "pending_delivered"]);

    const LIVE_EVENT_TYPES = new Set(["status", "delta", "say", "tool", "tool_progress", "progress", "ask", "ask_resolved", "turn_done"]);

    function trackHello(seq, replay) {
        const prev = pollCursor;
        if (!replay && seq < prev) handledSeqs.clear();
        pollCursor = seq;
        if (replay) return;
        if (prev > 0 && seq !== prev) void replayGap(prev);
        else if (prev === 0) void replayGap(0, false, FRESH_LOAD_GAP_MS);
    }

    function admit(msg, replay) {
        const seq = Number(msg.seq) || 0;
        if (msg.type === "hello") trackHello(seq, replay);
        else if (seq && seq <= pollCursor && !replay) return false;

        if (replay && !GAP_SAFE_TYPES.has(msg.type) && !REPLAY_AS_REFRESH.has(msg.type)) return false;
        if (seq && msg.type !== "hello") {
            if (handledSeqs.has(seq)) return false;
            handledSeqs.add(seq);
            if (handledSeqs.size > 4000) handledSeqs.delete(handledSeqs.values().next().value);
        }
        if (seq > pollCursor) pollCursor = seq;
        receivedEvent = true;
        return true;
    }

    function reloadAgents() {
        ignoreFailure(api.agents().then((r) => state.applyAgents(r)));
    }

    function ignoreFailure(promise) {
        promise.catch(() => {
            /* 실패해도 다음 이벤트나 재접속 때 다시 받는다 */
        });
    }

    function restorePendingAsks() {
        ignoreFailure(
            api.pendingAsks().then((r) => {
                for (const a of r?.asks || []) {
                    if (!a.expiresAt || Date.parse(a.expiresAt) > Date.now()) state.applyAsk(a.conversationId, a);
                }
            }),
        );
    }

    const HANDLERS = {
        hello() {
            backoff = 1000;
            state.setConn("connected");
            restorePendingAsks();
            refreshConversations();
            reloadAgents();
            state.fetchTodos().catch(() => {
                /* 실패해도 다음 이벤트나 재접속 때 다시 받는다 */
            });
            T.chat.refreshCurrent?.();
            T.notices?.refresh();
        },
        status(msg) {
            state.applySpeaker(msg.conversationId, msg.speaker, Boolean(msg.automated));
            state.applyStatus(msg.conversationId, msg.phase, msg.detail || "", msg.elapsedMs != null ? msg.elapsedMs : null, Boolean(msg.automated));
        },
        delta(msg) {
            state.applySpeaker(msg.conversationId, msg.speaker, Boolean(msg.automated));
            return state.applyDelta(msg.conversationId, Number(msg.offset) || 0, msg.text || "", Boolean(msg.automated));
        },
        say(msg) {
            state.applySpeaker(msg.conversationId, msg.speaker, Boolean(msg.automated));
            const sayText = String(msg.text || "").trim();
            state.applySay(msg.conversationId, sayText);
            if (sayText) notifyIncoming(msg.conversationId, sayText.slice(0, 180), `turn-${msg.conversationId || ""}`, "", msg.speaker);
        },
        tool(msg) {
            state.applySpeaker(msg.conversationId, msg.speaker, Boolean(msg.automated));
            const call = msg.call || {};
            state.applyTool(msg.conversationId, call.name, call.argsSummary);
        },
        tool_progress(msg) {
            state.applySpeaker(msg.conversationId, msg.speaker, Boolean(msg.automated));
            state.applyToolProgress(msg.conversationId, msg);
        },
        progress(msg) {
            state.applySpeaker(msg.conversationId, msg.speaker, Boolean(msg.automated));
            state.applyProgress(msg.conversationId, Array.isArray(msg.steps) ? msg.steps : []);
        },
        turn_done(msg) {
            state.applyTurnDone(
                msg.conversationId,
                msg.text || "",
                msg.stats || null,
                msg.error != null ? msg.error : null,
                msg.attachments || [],
                Boolean(msg.silent),
                msg.verification || null,
            );
            if (msg.error && msg.error !== "stopped_by_user" && !msg.automated) {
                const detail = typeof msg.error === "string" ? msg.error : msg.error?.detail || msg.error?.code || "";
                T.notices.alert({
                    title: chatTitle(msg.conversationId, msg.speaker),
                    text: T.i18n.t("errorPrefix") + (detail ? `: ${detail}` : ""),
                    conversationId: msg.conversationId,
                });
            }
            if (!msg.stopped && !msg.silent) {
                const body = (msg.text || "").trim() || (msg.error && (msg.error.detail || msg.error.code)) || "";
                if (body) notifyIncoming(msg.conversationId, body, `turn-${msg.conversationId || ""}`, "", msg.speaker);
            }
        },
        user_message(msg) {
            state.applyUserMessage(msg.conversationId, msg.text || "", msg.messageId);
        },
        pending_changed(msg) {
            state.applyPendingChanged(msg);
        },
        pending_delivered(msg) {
            state.applyPendingDelivered(msg);
        },
        turns_changed(msg) {
            state.touchTurns(msg.conversationId);
        },
        ask(msg) {
            state.applySpeaker(msg.conversationId, msg.speaker, Boolean(msg.automated));
            state.applyAsk(msg.conversationId, {
                askId: msg.askId,
                question: msg.question,
                options: msg.options,
                expiresAt: msg.expiresAt,
                secret: msg.secret,
                confirm: msg.confirm,
            });
            notifyIncoming(msg.conversationId, msg.question || "", `ask-${msg.askId || ""}`, "", msg.speaker);
        },
        ask_resolved(msg) {
            state.applyAskResolved(msg.conversationId, msg.askId, msg.answer);
        },
        notice(msg) {
            T.notices?.refresh();
            if (!msg.conversationId) notifyIncoming(null, msg.text || "", "notice");
        },
        notices_changed() {
            T.notices?.refresh();
        },
        sessions_compress(msg) {
            state.mergeSettingsLocal({ sessionsCompressing: !!msg.running });
        },
        oauth_done(msg) {
            state.emit("oauth_done", { kind: msg.kind, ok: !!msg.ok, detail: msg.detail || "" });
        },
        conversations_changed() {
            refreshConversations();
            reloadAgents();
        },
        todos_changed() {
            refreshTodos();
        },
        todo_due(msg) {
            const due = T.todosUI?.describeDue?.(msg) || msg.text || msg.title || "";
            T.notices?.refresh();
            notifyIncoming(msg.conversationId, due, `todo-${msg.url || ""}`, msg.url);
            refreshTodos();
        },
    };

    function handle(msg, replay = false) {
        if (!msg || typeof msg !== "object" || !msg.type) return;
        if (!admit(msg, replay)) return;
        if (replay && REPLAY_AS_REFRESH.has(msg.type)) {
            state.touchTurns(msg.conversationId);
            refreshConversations();
            return;
        }
        const applied = HANDLERS[msg.type]?.(msg);
        if (applied !== false && msg.conversationId && msg.seq && LIVE_EVENT_TYPES.has(msg.type)) {
            state.applyLiveSeq?.(msg.conversationId, msg.seq);
        }
    }

    let todosTimer = null;
    function refreshTodos() {
        clearTimeout(todosTimer);
        todosTimer = setTimeout(
            () =>
                state.fetchTodos().catch(() => {
                    /* 실패해도 다음 이벤트나 재접속 때 다시 받는다 */
                }),
            120,
        );
    }

    function refreshConversations() {
        clearTimeout(refreshTimer);
        refreshTimer = setTimeout(async () => {
            if (state.state.offline) return;
            try {
                const requestedAt = Date.now();
                const r = await api.conversations();
                state.replaceConversations(r?.conversations || [], requestedAt);
            } catch (_) {
                /* 다음 이벤트에서 재시도 */
            }
        }, 250);
    }

    let lastSeen = 0;
    let watchdog = null;

    function startPolling() {
        if (polling || stopped) return;
        polling = true;
        usingFetch = false;
        if (es) {
            quietly(() => es.close());
            es = null;
        }
        if (ctrl) {
            quietly(() => ctrl.abort());
            ctrl = null;
        }
        state.setConn("connecting");
        void pollLoop(generation);
    }

    async function pollLoop(gen) {
        let delay = 500;
        let first = true;
        while (polling && !stopped && gen === generation) {
            try {
                const catchUp = first && !pollCursor;
                first = false;
                const result = await api.eventsPoll(pollCursor, catchUp ? FRESH_LOAD_GAP_MS : 0);
                for (const event of result?.events || []) handle(event, catchUp);
                if (result?.gap) {
                    handledSeqs.clear();
                    HANDLERS.hello();
                }
                if (result && Number.isFinite(Number(result.cursor)) && Number(result.cursor) !== pollCursor) {
                    pollCursor = Number(result.cursor);
                }
                state.setConn("connected");
                delay = 500;
            } catch (err) {
                state.setConn("disconnected");
                if (err?.status === 401) T.app?.handleUnauthorized?.();
                delay = Math.min(delay * 2, 10_000);
            }
            if (polling && !stopped && gen === generation) await new Promise((resolve) => setTimeout(resolve, delay));
        }
    }

    function schedulePollingFallback() {
        clearTimeout(fallbackTimer);
        fallbackTimer = setTimeout(() => {
            if (!receivedEvent && !stopped) startPolling();
        }, 3000);
    }

    function startNative() {
        usingFetch = false;
        try {
            es = new EventSource("/api/events");
        } catch (_) {
            state.setConn("disconnected");
            return;
        }
        lastSeen = Date.now();
        es.onopen = () => {
            backoff = 1000;
            state.setConn("connected");
        };
        es.onmessage = (e) => {
            lastSeen = Date.now();
            try {
                handle(JSON.parse(e.data));
            } catch (_) {
                /* 잘못된 프레임 무시 */
            }
        };
        es.onerror = () => {
            state.setConn("disconnected");
        };
        schedulePollingFallback();
        armWatchdog();
    }

    function armWatchdog() {
        clearInterval(watchdog);
        watchdog = setInterval(() => {
            if (polling || stopped) return;
            if (Date.now() - lastSeen > 40_000) {
                lastSeen = Date.now(); // 재시작 연쇄 방지
                state.setConn("disconnected");
                if (usingFetch) {
                    quietly(() => ctrl?.abort());
                } else {
                    quietly(() => es?.close());
                    setTimeout(connect, 200);
                }
            }
        }, 5_000);
    }

    function handleSseLine(line) {
        if (!line.startsWith("data:")) return;
        const payload = line.slice(5).trim();
        if (!payload) return;
        try {
            handle(JSON.parse(payload));
        } catch (_) {
            /* 잘못된 프레임 무시 */
        }
    }

    function drainSseLines(buf, onLine) {
        let rest = buf;
        for (let nl = rest.indexOf("\n"); nl > -1; nl = rest.indexOf("\n")) {
            onLine(rest.slice(0, nl).replace(/\r$/, ""));
            rest = rest.slice(nl + 1);
        }
        return rest;
    }

    async function streamEncrypted(ctrl) {
        const tk = api.getToken();
        if (!tk || !T.transport?.ensure) return false;
        let active = false;
        try {
            active = await T.transport.ensure();
        } catch (_) {
            active = false;
        }
        if (!active) return false;
        let streamError = null;
        try {
            await T.transport.streamEvents(tk, ctrl.signal, (payload) => {
                lastSeen = Date.now();
                if (state.state.conn !== "connected") state.setConn("connected");
                try {
                    handle(JSON.parse(payload));
                } catch (_) {
                    /* 잘못된 프레임 무시 */
                }
            });
        } catch (err) {
            streamError = err;
        }
        if (streamError?.status === 401 || streamError?.code === "unauthorized") T.app?.handleUnauthorized?.();
        throw streamError || new Error("stream closed");
    }

    async function startFetch(gen) {
        usingFetch = true;
        lastSeen = Date.now();
        armWatchdog();
        schedulePollingFallback();
        while (!stopped && !polling && gen === generation) {
            ctrl = new AbortController();
            try {
                if (await streamEncrypted(ctrl)) return;
                const headers = { Accept: "text/event-stream" };
                const tk = api.getToken();
                if (tk) headers.Authorization = `Bearer ${tk}`;
                const res = await fetch("/api/events", { headers, signal: ctrl.signal });
                if (res.status === 401) T.app?.handleUnauthorized?.();
                if (!res.ok || !res.body) throw new Error(`sse status ${res.status}`);

                state.setConn("connected");
                lastSeen = Date.now();
                const reader = res.body.getReader();
                const dec = new TextDecoder();
                let buf = "";
                for (;;) {
                    const { done, value } = await reader.read();
                    if (done) break;
                    lastSeen = Date.now();
                    buf += dec.decode(value, { stream: true });
                    buf = drainSseLines(buf, handleSseLine);
                }
            } catch (_) {
                if (stopped || gen !== generation) break;
            }
            if (stopped || polling || gen !== generation) break;
            state.setConn("disconnected");
            await new Promise((r) => {
                timer = setTimeout(r, backoff);
            });
            backoff = Math.min(backoff * 2, 10000);
        }
    }

    function connect() {
        stopInternal();
        const gen = generation;
        stopped = false;
        backoff = 1000;
        receivedEvent = false;
        if (state.state.offline) {
            state.setConn("disconnected");
            return;
        }
        state.setConn("connecting");
        if (api.getToken()) startFetch(gen);
        else startNative();
    }

    function stopInternal() {
        generation += 1;
        stopped = true;
        polling = false;
        clearTimeout(fallbackTimer);
        clearInterval(watchdog);
        watchdog = null;
        usingFetch = false;
        if (es) {
            quietly(() => es.close());
            es = null;
        }
        if (ctrl) {
            quietly(() => ctrl.abort());
            ctrl = null;
        }
        clearTimeout(timer);
    }

    const HIDDEN_RECONNECT_MS = 10_000;
    let hiddenAt = 0;
    document.addEventListener("visibilitychange", () => {
        if (document.hidden) {
            hiddenAt = Date.now();
            return;
        }
        const longHidden = hiddenAt > 0 && Date.now() - hiddenAt >= HIDDEN_RECONNECT_MS;
        hiddenAt = 0;
        if (!state.state.offline && (longHidden || state.state.conn === "disconnected")) {
            connect();
            return;
        }
        refreshConversations();
        refreshTodos();
        T.chat?.refreshCurrent?.();
    });

    window.addEventListener("pagehide", stopInternal);
    window.addEventListener("pageshow", (e) => {
        if (e.persisted) connect();
    });
    window.addEventListener("beforeunload", stopInternal);

    T.events = { connect, refreshConversations };
})(window.Taby);
