((T) => {
    "use strict";

    T.chatCtx ??= {};
    const C = T.chatCtx;
    const { state } = T;
    const t = (k, v) => T.i18n.t(k, v);
    const thread = document.getElementById("thread");
    const hdrAvatar = document.getElementById("hdrAvatar");
    const hdrName = document.getElementById("hdrName");
    const hdrNameWrap = hdrName?.parentElement;
    let hdrTouchedWithTouch = false;

    const REVALIDATE_AFTER_MS = 3000;

    const OTHER_ROUTE_RE = /^\/(?:t(?:\/|$)|c\/)/;

    function syncUrlForChat(id, params) {
        if (OTHER_ROUTE_RE.test(location.pathname)) return;
        const bot = id ? state.chatByUuid(String(id)) : null;
        const qs = new URLSearchParams();
        if (params?.q) qs.set("q", params.q);
        if (params?.m != null) qs.set("m", String(params.m));
        if (params?.reply) qs.set("reply", "1");
        const query = qs.toString();
        const path = bot?.uuid ? `/a/${bot.uuid}` : "/";
        T.util.replaceUrl(path + (query ? `?${query}` : ""));
    }

    async function revalidateConversation(id) {
        const c = state.conv(id);
        if (c.loaded && Date.now() - (c.fetchedAt || 0) <= REVALIDATE_AFTER_MS) return;
        try {
            await state.refreshTurns(id);
        } catch (err) {
            if (!c.loaded) T.toast.show("error", T.api.errorText(err, t("errorPrefix")));
        }
    }

    async function open(id, opt) {
        const o = opt || {};
        const token = Symbol("open");
        open._token = token;
        state.setCurrent(id == null ? null : String(id));
        syncUrlForChat(id, o.params);
        const cached = id != null && Boolean(state.conv(id)?.loaded && state.conv(id)?.turns?.length);

        C.renderConversation(id != null ? C.scrollMem.get(String(id)) || null : null);

        if (id != null && !state.state.offline) {
            const revalidate = revalidateConversation(id);
            if (!cached) {
                await revalidate;
                state.startOlderPrefetch?.(String(id));
            } else {
                void revalidate.finally(() => state.startOlderPrefetch?.(String(id)));
            }
        }
        if (open._token !== token) return;

        if (o.params?.m != null) {
            C.revealIndex(Number(o.params.m));
            requestAnimationFrame(() => {
                scrollToMessage(`[data-midx="${Number(o.params.m)}"]`);
            });
        }
    }

    function scrollToMessage(selector) {
        const el = thread.querySelector(selector);
        if (!el) return false;
        el.scrollIntoView({ block: "center" });
        el.classList.add("msg-highlight");
        setTimeout(() => el.classList.remove("msg-highlight"), 1600);
        return true;
    }

    async function openMessageTarget(convId, t, m) {
        const target = `/a/${encodeURIComponent(convId)}`;
        if (location.pathname !== target) T.util.pushUrl(target);
        await T.app?.renderRoute?.();
        const targetConv = state.conv(convId);
        if (targetConv && targetConv.windowed !== false) {
            try {
                await state.loadAroundTurns(convId, Number(t));
            } catch {
                /* 점프 실패는 아래에서 현재 화면 기준으로 다시 시도한다 */
            }
        }
        const sel = `[data-t="${Number(t)}"][data-m="${Number(m)}"]`;
        for (let i = 0; i < 40; i++) {
            if (scrollToMessage(sel)) return true;
            if (state.state.currentId === String(convId)) C.revealTurnMessage(Number(t), Number(m));
            if (scrollToMessage(sel)) return true;
            await new Promise((r) => setTimeout(r, 100));
        }
        return false;
    }

    async function refreshCurrent() {
        const id = state.state.currentId;
        if (!id) return;
        try {
            await state.refreshTurns(id);
        } catch {
            // 실패해도 다음 이벤트나 재접속 때 다시 받는다
        }
    }

    const mobileMq = window.matchMedia("(max-width: 860px)");

    function isViewing(id) {
        if (!id || id !== state.state.currentId || document.hidden || !C.chatVisible()) return false;
        return !mobileMq.matches || document.body.classList.contains("mobile-chat");
    }

    const readInFlight = new Set();

    function syncRead() {
        const id = state.state.currentId;
        if (!isViewing(id) || state.state.offline || readInFlight.has(id)) return;
        if (!(Number(state.state.convs.get(id)?.meta?.unread) > 0)) return;
        readInFlight.add(id);
        state.upsertMeta({ id, unread: 0 });
        T.api
            .markRead(id)
            .catch(() => {
                /* 읽음 표시 실패는 서버 목록이 다음에 다시 내려줄 때 바로잡힌다 */
            })
            .finally(() => readInFlight.delete(id));
    }

    function refreshHeader() {
        hdrAvatar.replaceChildren();
        hdrAvatar.classList.remove("group-wrap", "has-img");
        setHeaderInfo(false);
        const bot = T.state.currentChat();
        const name = bot ? bot.name : "";
        document.body.classList.toggle("group-chat", Boolean(bot?.isGroup));
        if (T.spaces?.space?.() === "chat") document.title = name ? `${name} · tabyBot` : "tabyBot";
        const groupWrap = Boolean(bot?.isGroup && !bot.avatar);
        hdrAvatar.classList.toggle("group-wrap", groupWrap);
        if (groupWrap) {
            hdrAvatar.append(T.groupAvatar(T.state.groupMembers(bot)));
            hdrAvatar.style.backgroundColor = "transparent";
        } else if (bot) {
            T.avatarFace(hdrAvatar, bot);
        } else {
            hdrAvatar.classList.remove("has-img");
            hdrAvatar.style.backgroundColor = "var(--surface-2)";
        }
        hdrAvatar.style.color = "#fff";
        hdrName.textContent = name;
        setHeaderInfo(Boolean(bot));
    }

    function setHeaderInfo(on) {
        for (const el of [hdrAvatar, hdrNameWrap]) {
            if (!el) continue;
            el.classList.toggle("hdr-info", on);
            if (on) {
                el.setAttribute("role", "button");
                el.setAttribute("tabindex", "0");
                el.setAttribute("aria-label", t("menu"));
            } else {
                for (const a of ["role", "tabindex", "aria-label"]) el.removeAttribute(a);
            }
        }
    }

    function openHeaderActivity() {
        if (T.computerUI?.isOpen?.() || T.todosUI?.isOpen?.()) return;
        T.chatInfo?.openActivity?.(T.state.currentChat());
    }

    function openHeaderSettings(chat) {
        if (chat.isGroup) T.chatInfo?.open(chat);
        else if (chat.id) T.settingsUI?.open({ agentId: chat.id });
    }

    function headerMenuItems() {
        const chat = T.state.currentChat();
        if (!chat?.uuid) return [];
        return [
            { label: t("activityTitle"), icon: "list", onSelect: () => openHeaderActivity() },
            { label: chat.isGroup ? t("groupInfo") : t("agentEdit"), icon: "settings", onSelect: () => openHeaderSettings(chat) },
        ];
    }

    function openHeaderMenu(el) {
        const items = headerMenuItems();
        if (!items.length) return;
        if (hdrTouchedWithTouch) T.ctxmenu.open({ source: el, touch: true, items });
        else T.ctxmenu.open({ anchor: el, items });
    }

    function init() {
        for (const el of [hdrAvatar, hdrNameWrap]) {
            el?.addEventListener(
                "pointerdown",
                (e) => {
                    hdrTouchedWithTouch = e.pointerType === "touch";
                },
                { passive: true },
            );
            el?.addEventListener("click", () => {
                if (el.classList.contains("hdr-info")) openHeaderMenu(el);
            });
            el?.addEventListener("keydown", (e) => {
                if ((e.key === "Enter" || e.key === " ") && !e.isComposing && el.classList.contains("hdr-info")) {
                    e.preventDefault();
                    openHeaderMenu(el);
                }
            });
        }
        const routeIfCurrent = (p) => {
            if (p.id === state.state.currentId) C.requestSync();
        };

        state.on("status", routeIfCurrent);
        state.on("delta", routeIfCurrent);
        state.on("tool", routeIfCurrent);
        state.on("tool_progress", routeIfCurrent);
        state.on("progress", routeIfCurrent);
        state.on("ask", routeIfCurrent);
        state.on("ask_resolved", routeIfCurrent);
        state.on("settings", () => {
            refreshHeader();
        });
        state.on("bots", refreshHeader);

        state.on("turns", (p) => {
            if (p.id !== state.state.currentId) return;
            C.liveEls = null;
            C.renderConversation();
            C.updateJump();
        });

        state.on("turns_older", (p) => {
            if (p.id !== state.state.currentId) return;
            C.renderOlderTurns?.();
            C.updateJump();
        });

        state.on("pending", (p) => {
            if (p.id !== state.state.currentId) return;
            C.renderConversation();
            C.updateJump();
        });

        state.on("turn_done", (p) => {
            if (p.id !== state.state.currentId) return;
            C.liveEls = null;
            C.renderConversation();
            refreshHeader();
        });

        state.on("conversations", syncRead);
        state.on("current", syncRead);
        state.on("current", (id) => {
            if (!id) return;
            setTimeout(() => state.startOlderPrefetch?.(String(id)), 800);
        });

        T.i18n.onChange(() => {
            C.renderConversation();
        });
        T.time.onChange(() => C.renderConversation());
        let resizeQueued = false;
        window.addEventListener("resize", () => {
            if (resizeQueued) return;
            resizeQueued = true;
            requestAnimationFrame(() => {
                resizeQueued = false;
                C.fitBubblesIn(thread);
            });
        });
        new MutationObserver(() => {
            if (C.chatVisible()) syncRead();
        }).observe(document.body, { attributes: true, attributeFilter: ["class"] });
        document.addEventListener("visibilitychange", () => {
            if (!document.hidden) {
                const c = state.currentConv();
                if (c?.live) C.applySync();
                syncRead();
            }
        });

        refreshHeader();
    }

    T.chat = {
        init,
        open,
        refreshCurrent,
        submitMessage: C.submitMessage,
        refreshHeader,
        openMessageTarget,
        isViewing,
    };

    C.refreshHeader = refreshHeader;
})(window.Taby);
