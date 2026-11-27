/* tabyBot 웹 클라이언트: 대화 열기, 읽음 처리, 헤더, 이벤트 구독. */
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
    const hdrInfoBtn = document.getElementById("btnHdrInfo");

    /* ── 대화 열기 ──────────────────────────────────────────── */
    const REVALIDATE_AFTER_MS = 3000;

    // 할 일·컴퓨터 페이지는 자기 경로를 쓰므로, 채팅이 주소를 덮어쓰면 안 된다.
    const OTHER_ROUTE_RE = /^\/(?:t(?:\/|$)|c\/)/;

    // 주소를 /a/<uuid>?m=&q= 로 맞춘다. 다른 페이지가 열려 있으면 건드리지 않는다.
    function syncUrlForChat(id, params) {
        if (OTHER_ROUTE_RE.test(location.pathname)) return;
        const bot = id ? state.chatByUuid(String(id)) : null;
        const qs = new URLSearchParams();
        if (params?.q) qs.set("q", params.q);
        if (params?.m != null) qs.set("m", String(params.m));
        const query = qs.toString();
        const path = bot?.uuid ? `/a/${bot.uuid}` : "/";
        T.util.replaceUrl(path + (query ? `?${query}` : ""));
    }

    // 캐시는 낡았을 수 있다. 방금 받은 게 아니면 서버 정본으로 재검증한다.
    // 내용이 같으면 refreshTurns가 재렌더를 건너뛴다.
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
        // 로컬 스냅샷에 이 대화의 최근 메시지가 있으면 서버를 기다리지 않고 바로 그린다.
        const cached = id != null && Boolean(state.conv(id)?.loaded && state.conv(id)?.turns?.length);

        // 먼저 그린다. 캐시된 턴이 있으면 그대로, 없으면 빈 스레드. 로드를 기다렸다 그리면
        // 그동안 이전 대화가 화면에 남아 "다른 대화가 떴다가 바뀌는" 것처럼 보인다.
        // 그 대화에서 마지막으로 보던 위치로 돌아간다. 기억이 없으면 하단.
        C.renderConversation(id != null ? C.scrollMem.get(String(id)) || null : null);

        if (id != null && !state.state.offline) {
            const revalidate = revalidateConversation(id);
            // 캐시가 있으면 서버 동기화는 백그라운드로 보낸다. 없을 때만 기다린다.
            if (!cached) {
                await revalidate;
                state.startOlderPrefetch?.(String(id));
            } else {
                void revalidate.finally(() => state.startOlderPrefetch?.(String(id)));
            }
        }
        if (open._token !== token) return; // 로드 중 다른 대화로 전환됨

        // 1회성 파라미터 적용: 특정 메시지 이동(m)
        if (o.params?.m != null) {
            C.revealIndex(Number(o.params.m));
            requestAnimationFrame(() => {
                scrollToMessage(`[data-midx="${Number(o.params.m)}"]`);
            });
        }
    }

    // 검색 결과 등에서 특정 메시지로 점프: 찾으면 중앙으로 스크롤하고 하이라이트.
    function scrollToMessage(selector) {
        const el = thread.querySelector(selector);
        if (!el) return false;
        el.scrollIntoView({ block: "center" });
        el.classList.add("msg-highlight");
        setTimeout(() => el.classList.remove("msg-highlight"), 1600);
        return true;
    }

    // 검색 결과를 클릭하면 그 대화를 열고 서버 인덱스(턴/메시지)의 행으로 이동한다.
    // 본문이 할 일/컴퓨터 페이지여도 닫고 라우트를 채팅으로 바꾼다. 옆 창들은 그대로 둔다.
    async function openMessageTarget(convId, t, m) {
        const target = `/a/${encodeURIComponent(convId)}`;
        try {
            if (T.todosUI?.isOpen?.()) T.todosUI.hide();
            if (T.computerUI?.isOpen?.()) T.computerUI.hide();
        } catch (err) {
            console.error("tabyBot: closing pages for search jump failed:", err);
        }
        if (location.pathname !== target) T.util.pushUrl(target);
        T.app?.renderRoute();
        // 구간 화면은 최근 턴만 갖고 있어 옛 검색 결과의 인덱스가 없다. 점프할 때만 전체를 받는다.
        const targetConv = state.conv(convId);
        if (targetConv && targetConv.windowed !== false) {
            try {
                await state.loadAroundTurns(convId, Number(t));
            } catch {
                /* 점프 실패는 아래에서 현재 화면 기준으로 다시 시도한다 */
            }
        }
        const sel = `[data-t="${Number(t)}"][data-m="${Number(m)}"]`;
        // 라우트 전환과 대화 로드가 비동기라 행이 생길 때까지 짧게 기다린다.
        for (let i = 0; i < 40; i++) {
            if (scrollToMessage(sel)) return true;
            // 오래된 메시지는 아직 그려지지 않았을 수 있음.
            if (state.state.currentId === String(convId)) C.revealTurnMessage(Number(t), Number(m));
            if (scrollToMessage(sel)) return true;
            await new Promise((r) => setTimeout(r, 100));
        }
        return false;
    }

    // SSE 재접속 직후 서버 스냅샷과 맞춘다.
    // 정본은 서버 히스토리: refreshTurns가 실행 중 live/중간 발화와 병합해 적용한다.
    async function refreshCurrent() {
        const id = state.state.currentId;
        if (!id) return;
        try {
            await state.refreshTurns(id);
        } catch {
            // 실패해도 다음 이벤트나 재접속 때 다시 받는다
        }
    }

    /* ── 읽음 처리 ──────────────────────────────────────────── */
    // 사용자가 지금 이 대화를 실제로 보고 있는가: 현재 대화이고, 채팅 화면이 떠 있고
    // (모바일은 목록이 아닌 채팅 패널), 탭이 보이는 상태.
    const mobileMq = window.matchMedia("(max-width: 860px)");

    function isViewing(id) {
        if (!id || id !== state.state.currentId || document.hidden || !C.chatVisible()) return false;
        return !mobileMq.matches || document.body.classList.contains("mobile-chat");
    }

    // 보고 있는 대화에 안 읽은 발화가 있으면 서버에 읽음으로 알린다(다른 기기 배지도 지워진다).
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

    /* ── 헤더(봇 아바타/이름) ────────────────────────────────── */
    function refreshHeader() {
        // 컴퓨터 뷰가 열려 있으면 헤더/타이틀은 그 페이지가 소유한다.
        if (T.computerUI?.isOpen?.()) return;
        hdrAvatar.replaceChildren();
        hdrAvatar.classList.remove("group-wrap", "has-img");
        setHeaderInfo(false);
        if (T.todosUI?.isOpen?.()) {
            const name = t("todos");
            document.title = `${name} · tabyBot`;
            hdrAvatar.append(T.icon("list", "icon-sm"));
            hdrAvatar.style.backgroundColor = "var(--accent)";
            hdrAvatar.style.color = "#fff";
            hdrName.textContent = name;
            hdrInfoBtn?.classList.add("hidden");
            return;
        }
        const bot = T.state.currentChat();
        const name = bot ? bot.name : "";
        // 그룹 대화방에는 봇 컴퓨터가 없다. 헤더의 컴퓨터 버튼을 자리는 둔 채 감춘다.
        document.body.classList.toggle("group-chat", Boolean(bot?.isGroup));
        // i 버튼: 대화방이 열려 있을 때만 보인다. 누르면 그 대화의 활동 창이 열린다.
        hdrInfoBtn?.classList.toggle("hidden", !bot);
        document.title = name ? `${name} · tabyBot` : "tabyBot";
        const groupWrap = Boolean(bot?.isGroup && !bot.avatar);
        hdrAvatar.classList.toggle("group-wrap", groupWrap);
        if (groupWrap) {
            // 사진이 없는 그룹 대화방: 멤버 아바타를 겹친 묶음. 바탕은 비워 두고 묶음이 칸을 채운다.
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

    // 대화방이 열려 있으면 헤더의 아바타와 이름을 눌러 대화 정보 창을 연다(메신저처럼).
    function setHeaderInfo(on) {
        for (const el of [hdrAvatar, hdrNameWrap]) {
            if (!el) continue;
            el.classList.toggle("hdr-info", on);
            if (on) {
                el.setAttribute("role", "button");
                el.setAttribute("tabindex", "0");
                el.setAttribute("aria-label", T.state.currentChat()?.isGroup ? t("groupInfo") : t("agentInfo"));
            } else {
                for (const a of ["role", "tabindex", "aria-label"]) el.removeAttribute(a);
            }
        }
    }

    function openHeaderInfo() {
        if (T.computerUI?.isOpen?.() || T.todosUI?.isOpen?.()) return;
        T.chatInfo?.open(T.state.currentChat());
    }

    /* ── 구독 ───────────────────────────────────────────────── */
    function init() {
        for (const el of [hdrAvatar, hdrNameWrap]) {
            el?.addEventListener("click", () => {
                if (el.classList.contains("hdr-info")) openHeaderInfo();
            });
            el?.addEventListener("keydown", (e) => {
                if ((e.key === "Enter" || e.key === " ") && !e.isComposing && el.classList.contains("hdr-info")) {
                    e.preventDefault();
                    openHeaderInfo();
                }
            });
        }
        hdrInfoBtn?.addEventListener("click", () => {
            T.chatInfo?.openActivity(T.state.currentChat());
        });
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
        // 에이전트나 그룹 대화방이 바뀌면(이름, 색, 멤버) 헤더의 이름과 아바타도 다시 그린다.
        state.on("bots", refreshHeader);
        state.on("todos", () => {
            if (T.todosUI?.isOpen?.()) refreshHeader();
        });

        // 서버 정본 갱신: 턴 순서/병합은 항상 서버 응답 기준으로 다시 그린다.
        state.on("turns", (p) => {
            if (p.id !== state.state.currentId) return;
            C.liveEls = null;
            C.renderConversation();
            C.updateJump();
        });

        // 위로 올려 이전 구간을 받은 경우. 보던 위치를 앵커로 잡고 위에만 덧붙인다.
        state.on("turns_older", (p) => {
            if (p.id !== state.state.currentId) return;
            C.renderOlderTurns?.();
            C.updateJump();
        });

        // 대기 메시지의 편집, 취소, 전달. 기록이 바뀌기 전에도 버블 표시를 바로 맞춘다.
        state.on("pending", (p) => {
            if (p.id !== state.state.currentId) return;
            C.renderConversation();
            C.updateJump();
        });

        state.on("turn_done", (p) => {
            if (p.id !== state.state.currentId) return;
            // 라이브 DOM을 승격하지 않는다. 스트림이 없거나 비면 빈 껍데기만 남아
            // 새로고침(서버 히스토리) 전까지 답이 안 보인다. 항상 turns 기준으로 그린다.
            C.liveEls = null;
            C.renderConversation();
            refreshHeader();
        });

        state.on("conversations", syncRead);
        state.on("current", syncRead);
        // 대화가 바뀌면 잠시 뒤 이전 구간 미리 받기를 시작한다. 서버 재검증(304 포함)이
        // 끝난 뒤라야 hasOlder를 믿을 수 있어서 바로 부르지 않는다.
        state.on("current", (id) => {
            if (!id) return;
            setTimeout(() => state.startOlderPrefetch?.(String(id)), 800);
        });

        T.i18n.onChange(() => {
            C.renderConversation();
        });
        // 설정에서 시간대를 바꾸면 메시지 시각과 날짜 구분선을 다시 그린다.
        T.time.onChange(() => C.renderConversation());
        window.addEventListener("resize", () => C.fitBubblesIn(thread));
        // 다른 라우트가 채팅을 가렸다가 놓는 순간을 감지한다. display:none으로
        // 숨겨진 스크롤러는 위치가 리셋되고 할일 페이지는 같은 스크롤러를 쓰므로,
        // 다시 보이는 시점에 마지막으로 기억한 위치를 복원한다.
        let chatShown = C.chatVisible();
        new MutationObserver(() => {
            // 화면 전환(목록↔채팅, 설정 닫힘 등)으로 대화가 보이게 됐으면 읽음 처리한다.
            syncRead();
            const shown = C.chatVisible();
            if (shown === chatShown) return;
            chatShown = shown;
            // WebKit은 display가 none에서 block으로 바뀌어 다시 보이는 스크롤러의 scrollTop을
            // 레이아웃 단계에서 0으로 리셋한다. 마이크로태스크/첫 rAF에서 복원하면
            // 리셋이 복원을 덮어 채팅이 맨 위로 튄다. 레이아웃이 확정된 뒤에 복원하며,
            // 그 사이 리셋이 쏘는 스크롤 이벤트는 restorePending으로 걸러낸다.
            if (shown) {
                C.restorePending = true;
                requestAnimationFrame(() =>
                    requestAnimationFrame(() => {
                        C.restorePending = false;
                        C.restoreScroll(C.renderedId ? C.scrollMem.get(C.renderedId) : null);
                    }),
                );
            }
        }).observe(document.body, { attributes: true, attributeFilter: ["class"] });
        // 숨김 복귀 시 버퍼된 스트림을 즉시 반영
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
