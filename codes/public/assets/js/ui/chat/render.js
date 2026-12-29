((T) => {
    "use strict";

    T.chatCtx ??= {};
    const C = T.chatCtx;
    const { state } = T;
    const t = (k, v) => T.i18n.t(k, v);
    const thread = document.getElementById("thread");
    const scroller = document.getElementById("scroller");

    const FIRST_PAGE = 30;
    const PAGE = 40;
    const LOAD_MORE_PX = 1200;
    const renderFrom = new Map();
    let visibleRefs = [];
    let drawn = null;
    let drawnBase = 0;

    function isSilentMarked(text) {
        const s = String(text || "").trim();
        return s.startsWith("__SILENT__") || s.endsWith("__SILENT__");
    }

    function collectVisible(c) {
        const flat = [];
        c.turns.forEach((turn, ti) => {
            const messages = turn.messages || [];
            messages.forEach((m, index) => {
                flat.push({ m, turn, t: ti, mi: index });
            });
        });
        const visible = flat.filter((f) => {
            if (f.m.role === "tool") return false;
            const text = typeof f.m.content === "string" ? f.m.content.trim() : "";
            if (f.m.role === "assistant") {
                if (!text && !(f.m.attachments || []).length) return false;
                if (isSilentMarked(text)) return false;
            }
            if (f.m.role === "user" && text.includes("[tabybot-scheduled]")) return false;
            return true;
        });
        const lastAssistantOfTurn = new Map();
        for (const f of visible) {
            f.attachments = [];
            if (f.m.role === "assistant") lastAssistantOfTurn.set(f.turn, f);
        }
        for (const f of lastAssistantOfTurn.values()) {
            const atts = f.turn.attachments;
            if (atts?.length) f.attachments = atts;
        }

        const lastOfTurn = new Map();
        visible.forEach((f, i) => {
            if (f.m.role === "assistant") lastOfTurn.set(f.turn, i);
        });
        return { visible, lastOfTurn };
    }

    function renderConversation(mem) {
        const keep = mem === undefined ? C.captureScroll() : mem;
        const same = C.renderedId === state.state.currentId;
        C.liveEls = null;
        C.renderedId = state.state.currentId;
        if (C.bubbleRo) C.bubbleRo.disconnect();
        thread.textContent = "";
        const c = state.currentConv();
        const prevVisible = drawn?.visible?.length ?? 0;

        if (!c) {
            visibleRefs = [];
            drawn = null;
            C.askedIds = new Set();
            thread.append(C.buildEmptyState());
            C.refreshHeader();
            C.restoreScroll(keep);
            return;
        }

        const { visible, lastOfTurn } = collectVisible(c);
        drawnBase = Number(c.turnStart) || 0;
        visibleRefs = visible.map((f) => ({ t: f.t + drawnBase, mi: f.mi }));
        C.askedIds = new Set(visible.filter((f) => f.m.role === "ask" && f.m.askId).map((f) => f.m.askId));
        drawn = { c, visible, lastOfTurn };

        const id = String(state.state.currentId);
        const firstPaint = prevVisible === 0 && visible.length > FIRST_PAGE;
        const replaced = c.windowReplaced === true || firstPaint;
        if (c.windowReplaced === true) c.windowReplaced = false;
        const keepToRestore = replaced ? null : keep;
        let from = same && !replaced && renderFrom.has(id) ? renderFrom.get(id) : Math.max(0, visible.length - FIRST_PAGE);
        if (!same || replaced) from = Math.min(from, Math.max(0, visible.length - FIRST_PAGE));
        from = Math.max(0, Math.min(from, visible.length));
        renderFrom.set(id, from);

        if (from === 0 && (c.loaded || state.state.offline)) thread.append(C.buildEmptyState());

        thread.append(buildRows(from, visible.length));

        for (const p of c.pending) thread.append(buildPendingRow(p));

        if (c.live) mountLive(c.live);

        C.refreshHeader();
        C.restoreScroll(keepToRestore);
        requestAnimationFrame(() => {
            C.fitBubblesIn(thread);
            if (keepToRestore?.pinned && C.pinnedBottom) C.scrollToBottom(false);
        });
    }

    function speakerLabelAt(visible, i) {
        const f = visible[i];
        const speaker = f.m.role !== "user" && f.m.role !== "notice" ? f.turn.speaker || null : null;
        const prev = i > 0 ? visible[i - 1] : null;
        return speaker && !(prev && prev.m.role !== "user" && prev.m.role !== "notice" && prev.turn.speaker === speaker) ? speaker : null;
    }

    function setRowMeta(el, f, i) {
        if (f.m.role !== "user" && f.m.role !== "notice" && f.turn.speaker) el.dataset.speaker = f.turn.speaker;
        el.dataset.midx = String(i);
        el.dataset.t = String(f.t + drawnBase);
        el.dataset.m = String(f.mi);
        if (f.m.id) el.dataset.msgId = String(f.m.id);
    }

    function buildRows(from, to) {
        const { visible, lastOfTurn } = drawn;
        const frag = document.createDocumentFragment();
        let lastDayKey = null;
        for (let i = from; i < to; i++) {
            const f = visible[i];
            let el;
            const rawAt = f.m.at || f.turn.at;
            const msgAt = f.m.hideTime ? null : rawAt;
            const dayKey = C.dayKeyOf(rawAt);
            if (dayKey && dayKey !== lastDayKey) {
                lastDayKey = dayKey;
                frag.append(T.h("div", { class: "date-sep", role: "separator" }, [T.h("span", { text: C.fmtMsgDate(rawAt) })]));
            }
            const label = speakerLabelAt(visible, i);
            if (f.m.role === "notice") {
                el = T.h("div", { class: "thread-intro room-notice", role: "status" }, [T.h("span", { text: f.m.content || "" })]);
            } else if (f.m.role === "ask") {
                const stack = T.h("div", { class: "msg-stack" }, [C.buildAskCard(f.m)]);
                if (label) stack.prepend(C.buildSpeakerLabel(label, f.turn.speakerName));
                el = T.h("div", { class: "msg-row assistant ask-row" }, [stack]);
            } else if (f.m.role === "user") {
                const text = f.m.content || (f.m.isParts && !f.m.attachments?.length && !f.m.imageUrl ? t("imagePlaceholder") : "");
                el = C.buildUserMessage(text, f.m.imageUrl, false, f.m.attachments, msgAt, f.m.replyTo);
            } else {
                el = C.buildAssistant(f.m.content || "", {
                    verification: lastOfTurn.get(f.turn) === i ? f.turn.verification : null,
                    attachments: f.attachments,
                    at: msgAt,
                    speaker: label,
                    speakerName: f.turn.speakerName,
                });
            }
            setRowMeta(el, f, i);
            frag.append(el);
            C.watchBubble(el.querySelector(".bubble"));
        }
        return frag;
    }

    function renderOlderTurns() {
        const c = state.currentConv();
        if (!c || !drawn) return;
        const keep = C.captureScroll();
        const nextVisible = collectVisible(c).visible.length;
        const added = Math.max(0, nextVisible - (drawn.visible?.length || 0));
        if (!keep?.pinned && keep?.midx != null && added) keep.midx = String(Number(keep.midx) + added);
        renderConversation(keep);
    }

    function prependRows(to) {
        const id = String(state.state.currentId);
        const old = renderFrom.get(id) ?? 0;
        if (!drawn || to >= old) return;
        const anchor = thread.querySelector(".msg-row[data-midx]");
        const before = anchor?.getBoundingClientRect().top;
        const first = thread.firstElementChild;
        const at = (i) => drawn.visible[i].m.at || drawn.visible[i].turn.at;
        if (first?.classList.contains("date-sep") && C.dayKeyOf(at(old - 1)) === C.dayKeyOf(at(old))) first.remove();
        const frag = buildRows(to, old);
        if (to === 0 && (drawn.c.loaded || state.state.offline)) frag.prepend(C.buildEmptyState());
        thread.prepend(frag);
        renderFrom.set(id, to);
        if (anchor) scroller.scrollTop += anchor.getBoundingClientRect().top - before;
    }

    function revealIndex(i) {
        const id = String(state.state.currentId);
        if (!Number.isInteger(i) || i < 0 || (renderFrom.get(id) ?? 0) <= i) return;
        prependRows(Math.max(0, i - 20));
    }

    function revealTurnMessage(t, m) {
        revealIndex(visibleRefs.findIndex((r) => r.t === t && r.mi === m));
    }

    let loadingMore = false;
    let loadingOlder = false;
    scroller.addEventListener("scroll", () => {
        if (loadingMore || scroller.scrollTop > LOAD_MORE_PX || !C.chatVisible()) return;
        const id = String(state.state.currentId);
        const from = renderFrom.get(id) ?? 0;
        const c = state.currentConv();
        if (!c || C.renderedId !== state.state.currentId) return;
        if (c.windowed !== false && c.hasOlder && !loadingOlder) {
            loadingOlder = true;
            state
                .loadOlderTurns(id)
                .catch(() => {
                    /* 실패해도 다음 스크롤에서 다시 시도한다 */
                })
                .finally(() => {
                    loadingOlder = false;
                });
        }
        if (!from) return;
        loadingMore = true;
        requestAnimationFrame(() => {
            loadingMore = false;
            if (C.renderedId === state.state.currentId) prependRows(Math.max(0, from - PAGE));
        });
    });

    let loadingNewer = false;
    scroller.addEventListener("scroll", () => {
        if (!C.chatVisible() || loadingNewer) return;
        const c = state.currentConv();
        if (!c || c.windowed === false || (c.turnsNewer <= 0 && !c.newerGap)) return;
        const bottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
        if (bottom > LOAD_MORE_PX) return;
        loadingNewer = true;
        state
            .loadNewerTurns(String(state.state.currentId))
            .catch(() => {
                /* 실패해도 다음 스크롤에서 다시 시도한다 */
            })
            .finally(() => {
                loadingNewer = false;
            });
    });

    const PHASE_KEY = {
        generating: "generating",
        thinking: "thinking",
        tools: "runningTool",
        verifying: "verifying",
        compressing: "compressing",
        self_improving: "selfImproving",
        searching: "searching",
    };

    function mountLive(live) {
        const root = T.h("div", { class: "msg-row assistant live" });
        const shimmerEl = T.h("span", { class: "shimmer", text: "●●●" });
        const statusEl = T.h("div", { class: "gen-label", role: "status" }, [shimmerEl]);
        const interEl = T.h("div", { class: "live-inter hidden" });
        const toolsEl = T.h("div", { class: "tool-stack hidden" });
        const asksEl = T.h("div", { class: "asks hidden" });
        const textEl = T.h("div", { class: "live-text" });
        const partsEl = T.h("div", { class: "live-parts" });
        const bubble = T.h("div", { class: "bubble bubble-end" }, [statusEl, textEl]);
        const speakerEl = T.h("div", { class: "live-speaker" });
        root.append(T.h("div", { class: "msg-stack" }, [speakerEl, interEl, toolsEl, asksEl, partsEl, bubble]));
        thread.append(root);
        const stream = T.mdStream.create(textEl, {
            shown: live.streamShown || 0,
            onProgress(n) {
                live.streamShown = n;
            },
            onRender() {
                const shown = Boolean(stream?.text.trim());
                statusEl.classList.toggle("hidden", shown);
                if (C.pinnedBottom) C.scrollToBottom(false);
                C.updateJump();
                C.fitBubbleRadius(bubble);
            },
        });
        C.liveEls = {
            live,
            conv: state.currentConv(),
            root,
            bubble,
            partsEl,
            partsSig: "",
            speakerEl,
            speaker: null,
            statusEl,
            toolsEl,
            asksEl,
            interEl,
            stream,
            progressSig: null,
            interSig: null,
            askSig: "",
            labelKey: null,
        };
        C.watchBubble(bubble);
        syncLive(live);
    }

    function activeStoredAssistantTexts(c) {
        const turns = c?.turns || [];
        for (let i = turns.length - 1; i >= 0; i -= 1) {
            const turn = turns[i];
            if (turn.status !== "in_progress") continue;
            const speaker = c.live?.speaker || null;
            if (speaker && turn.speaker && turn.speaker !== speaker) continue;
            const texts = new Set();
            for (const message of turn.messages || []) {
                if (message?.role !== "assistant") continue;
                const value = typeof message.content === "string" ? message.content.trim() : "";
                if (value) texts.add(value);
            }
            return texts;
        }
        return new Set();
    }

    function renderLiveParts(parts) {
        const sig = JSON.stringify(parts);
        if (sig === C.liveEls.partsSig) return;
        C.liveEls.partsSig = sig;
        C.liveEls.partsEl.replaceChildren(
            ...parts.map((part) => {
                const bubble = T.h("div", { class: "bubble" }, [T.md.render(part)]);
                C.enhanceFileLinks(bubble);
                C.watchBubble(bubble);
                return bubble;
            }),
        );
    }

    function syncLive(live) {
        if (!C.liveEls) return;
        const storedTexts = activeStoredAssistantTexts(C.liveEls.conv || state.currentConv());

        if (live.speaker !== C.liveEls.speaker) {
            C.liveEls.speaker = live.speaker || null;
            const prev = C.liveEls.root.previousElementSibling;
            const same = prev?.classList.contains("assistant") && prev.dataset.speaker === live.speaker;
            C.liveEls.speakerEl.replaceChildren(...(live.speaker && !same ? [C.buildSpeakerLabel(live.speaker)] : []));
        }

        const key = PHASE_KEY[live.phase] || "generating";
        if (C.liveEls.labelKey !== key) {
            C.liveEls.labelKey = key;
            C.liveEls.statusEl.setAttribute("aria-label", t(key));
        }

        const rawText = live.automated ? "" : live.text;
        const text = rawText && storedTexts.has(rawText.trim()) ? "" : rawText;
        const parts = C.splitBubbles(text);
        renderLiveParts(parts.slice(0, -1));
        C.liveEls.stream.update(parts.at(-1) || "");
        if (!text) C.liveEls.statusEl.classList.remove("hidden");

        const intermediate = live.intermediate.filter((item) => !storedTexts.has(String(item || "").trim()));
        const interSig = JSON.stringify(intermediate);
        if (interSig !== C.liveEls.interSig) {
            C.liveEls.interSig = interSig;
            C.liveEls.interEl.replaceChildren(
                ...intermediate.map((item) => {
                    const bubble = T.h("div", { class: "bubble inter" }, [T.md.render(item)]);
                    C.enhanceFileLinks(bubble);
                    return bubble;
                }),
            );
            C.liveEls.interEl.classList.toggle("hidden", !intermediate.length);
        }

        const progressSig = `${live.progress?.length || 0}:${live.progress?.filter((s) => s.done).length || 0}:${live.tools.length}:${live.tools.some((x) => x.phase !== "end") ? 1 : 0}`;
        if (progressSig !== C.liveEls.progressSig) {
            C.liveEls.progressSig = progressSig;
            T.progressUI.render(C.liveEls.toolsEl, live);
            if (C.pinnedBottom) C.scrollToBottom(true);
        }
        C.liveEls.bubble.classList.toggle("hidden", !live.text && (live.progress?.length || 0) > 0);

        const liveAsks = live.asks.filter((a) => !C.askedIds?.has(a.askId));
        const sig = liveAsks.map((a) => `${a.askId}:${a.answer != null}:${a.resolved}`).join("|");
        if (sig !== C.liveEls.askSig) {
            C.liveEls.askSig = sig;
            C.liveEls.asksEl.replaceChildren(...liveAsks.map(C.buildAskCard));
            C.liveEls.asksEl.classList.toggle("hidden", !liveAsks.length);
        }

        if (C.pinnedBottom) C.scrollToBottom(false);
        C.updateJump();
        C.fitBubbleRadius(C.liveEls.bubble);
    }

    function applySync() {
        const c = state.currentConv();
        if (!c?.live) return;
        if (C.liveEls && C.liveEls.live !== c.live) {
            C.liveEls.root.remove();
            C.liveEls = null;
        }
        if (!C.liveEls) {
            mountLive(c.live);
            return;
        }
        syncLive(c.live);
    }

    function requestSync() {
        if (C.rafPending) return;
        C.rafPending = true;
        let flushed = false;
        const run = () => {
            if (flushed) return;
            flushed = true;
            C.rafPending = false;
            applySync();
        };
        requestAnimationFrame(run);
        setTimeout(run, 120);
    }

    function currentThreadId() {
        return state.state.currentId || null;
    }

    function newClientId() {
        if (window.crypto?.randomUUID) return window.crypto.randomUUID();
        const bytes = new Uint8Array(16);
        window.crypto.getRandomValues(bytes);
        return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
    }

    function buildPendingStatus(p) {
        return T.h("div", { class: "msg-pending-status" }, [
            T.h("span", { class: "msg-pending-label", text: t("pendingUntilModel") }),
            T.h("button", { type: "button", class: "msg-pending-btn", text: t("edit"), onclick: () => C.editPending(p.id) }),
            T.h("button", { type: "button", class: "msg-pending-btn", text: t("cancel"), onclick: () => void C.cancelPending(p.id) }),
        ]);
    }

    function buildPendingRow(p) {
        const el = C.buildUserMessage(p.text, null, !p.sent, p.attachments, p.at, p.replyTo);
        el.dataset.pending = p.id;
        el.dataset.msgId = String(p.id);
        if (p.sent && !p.delivered) {
            el.classList.add("pending-queued");
            el.querySelector(".msg-user-stack")?.append(buildPendingStatus(p));
        }
        C.watchBubble(el.querySelector(".bubble"));
        return el;
    }

    async function editPending(id) {
        const convId = currentThreadId();
        if (!convId) return;
        const p = state.conv(convId)?.pending.find((x) => x.id === id);
        if (!p) return;
        try {
            await T.api.cancelPendingMessage(convId, id);
        } catch (err) {
            if (err?.status === 409 && err.payload?.error === "already_delivered") {
                T.toast.show("info", t("alreadyDelivered"));
                T.state.applyPendingDelivered({ conversationId: convId, ids: [id] });
                T.state.touchTurns(convId);
                return;
            }
            T.toast.show("error", T.api.errorText(err, t("pendingActionFailed")));
            return;
        }
        T.state.applyPendingChanged({ conversationId: convId, action: "cancel", id });
        T.composer.startEdit({ conversationId: convId, id, text: p.text, attachments: p.attachments || [], replyTo: p.replyTo || null });
    }

    async function cancelPending(id) {
        const convId = currentThreadId();
        if (!convId) return;
        try {
            await T.api.cancelPendingMessage(convId, id);
            T.state.applyPendingChanged({ conversationId: convId, action: "cancel", id });
        } catch (err) {
            if (err?.status === 409 && err.payload?.error === "already_delivered") {
                T.toast.show("info", t("alreadyDelivered"));
                T.state.applyPendingDelivered({ conversationId: convId, ids: [id] });
                T.state.touchTurns(convId);
                return;
            }
            T.toast.show("error", T.api.errorText(err, t("pendingActionFailed")));
        }
    }

    function pendingRow(id) {
        return [...thread.querySelectorAll(".msg-row[data-pending]")].find((el) => el.dataset.pending === id) || null;
    }

    async function submitMessage(payload) {
        const text = (payload?.text ? String(payload.text) : "").trim();
        const atts = payload?.attachments || [];
        const replyTo = payload?.replyTo && typeof payload.replyTo === "object" ? payload.replyTo : null;
        if (!text && !atts.length) return false;

        const convId = currentThreadId();
        if (!convId) {
            T.toast.show("error", t("selectBotFirst"));
            return false;
        }
        const c = state.conv(convId);
        if (c.turnsNewer > 0 && T.state.loadLatestWindow) void T.state.loadLatestWindow(convId);

        const pend = {
            id: newClientId(),
            text,
            attachments: atts,
            at: new Date().toISOString(),
            sent: false,
            ...(replyTo ? { replyTo } : {}),
        };
        c.pending.push(pend);

        thread.querySelector(".thread-intro")?.remove();
        const liveRoot = C.liveEls?.root?.parentElement === thread ? C.liveEls.root : null;
        thread.insertBefore(buildPendingRow(pend), liveRoot);
        C.refreshHeader();
        C.scrollToBottom(false);

        try {
            const sent = await T.api.sendMessage(convId, text, atts.map((a) => a.id).filter(Boolean), pend.id, replyTo);
            const oldId = pend.id;
            if (sent?.id && String(sent.id) !== pend.id) pend.id = String(sent.id);
            pend.sent = true;
            pend.attachments = atts.map(({ objUrl: _objUrl, ...rest }) => rest);
            const old = pendingRow(oldId) || pendingRow(pend.id);
            if (old) old.replaceWith(buildPendingRow(pend));
            return true;
        } catch (err) {
            const i = c.pending.indexOf(pend);
            if (i > -1) c.pending.splice(i, 1);
            if (state.state.currentId === convId) pendingRow(pend.id)?.remove();
            const notConfigured = err?.status === 409 && err.payload?.error === "not_configured";
            T.toast.show("error", notConfigured ? T.api.errorDetail(err) : T.api.errorText(err, t("sendFailed")));
            if (notConfigured) T.app?.openSettings?.("model");
            return false;
        }
    }

    C.renderConversation = renderConversation;
    C.renderOlderTurns = renderOlderTurns;
    C.revealIndex = revealIndex;
    C.revealTurnMessage = revealTurnMessage;
    C.applySync = applySync;
    C.requestSync = requestSync;
    C.submitMessage = submitMessage;
    C.editPending = editPending;
    C.cancelPending = cancelPending;
})(window.Taby);
