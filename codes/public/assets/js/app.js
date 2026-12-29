/* tabyBot 웹 클라이언트: 부트스트랩. 테마, i18n, 서버 데이터, SSE 연결을 차례로 준비한다. */
((T) => {
    "use strict";

    const { state } = T;
    const t = (k) => T.i18n.t(k);

    const THEME_KEY = "tabybot.theme";
    let booted = false;
    let painted = false;
    let bootToken = 0;
    let offlineTimer = 0;
    let offlineDelay = 5000;
    let authPromptOpen = false;
    let vvFullHeight = 0;
    let vvLastHeight = 0;
    let revealTimer = 0;
    let keyboardMove = null;
    let appliedHeight = 0;
    let shrinkTimer = 0;
    let shrinkConfirmed = false;
    const KB_OPEN_MS = 320;
    const KB_OPEN_EASE = "cubic-bezier(0.15, 0.9, 0.45, 1)";
    const KB_OPEN_DELAY_MS = 32;
    const KB_CLOSE_MS = 180;
    const KB_CLOSE_EASE = "cubic-bezier(0.33, 1, 0.68, 1)";
    const SHRINK_CONFIRM_MS = 250;
    const reduceMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    const coarsePointer = window.matchMedia?.("(pointer: coarse)");
    const REVEAL_DELAY_MS = 120;
    const FOCUS_MARGIN = 12;
    const NON_TEXT_INPUT = /^(button|checkbox|radio|range|color|file|submit|reset|image|hidden)$/;

    /* ── 테마 ───────────────────────────────────────────────── */
    function applyTheme(theme) {
        const v = theme === "light" ? "light" : "dark";
        document.documentElement.dataset.theme = v;
        const themeMeta = document.querySelector('meta[name="theme-color"]');
        if (themeMeta) themeMeta.setAttribute("content", v === "light" ? "#ffffff" : "#000000");
        try {
            localStorage.setItem(THEME_KEY, v);
        } catch {
            // 저장소를 쓸 수 없는 환경(사생활 보호 모드 등)에서는 저장하지 않고 넘어간다
        }
        const use = document.querySelector("#themeIcon use");
        if (use) use.setAttribute("href", v === "dark" ? "#i-sun" : "#i-moon");
    }

    function storedTheme() {
        try {
            return localStorage.getItem(THEME_KEY);
        } catch (_) {
            return null;
        }
    }

    function showLoading() {
        const el = document.getElementById("appLoading");
        if (el) el.hidden = false;
    }

    function hideLoading() {
        const el = document.getElementById("appLoading");
        if (el) el.hidden = true;
    }
    function syncKeyboardBackground(atY) {
        const root = document.documentElement;
        if (!document.body.classList.contains("kb-open")) {
            root.style.removeProperty("--kb-bg");
            return;
        }
        const vv = window.visualViewport;
        const bottom = atY ?? (vv?.offsetTop || 0) + (vv?.height || window.innerHeight) - 2;
        const y = Math.min(window.innerHeight - 1, Math.max(0, Math.round(bottom)));
        for (let el = document.elementFromPoint(window.innerWidth / 2, y); el && el !== root; el = el.parentElement) {
            const color = getComputedStyle(el).backgroundColor;
            if (color && color !== "transparent" && !/^rgba\(.*,\s*0\)$/.test(color)) {
                root.style.setProperty("--kb-bg", color);
                return;
            }
        }
        root.style.removeProperty("--kb-bg");
    }

    function keepScrollerBottom(change) {
        const anchors = [...document.querySelectorAll("#scroller")].map((el) => ({
            el,
            fromBottom: el.scrollHeight - el.scrollTop - el.clientHeight,
        }));
        change();
        const wrap = document.getElementById("composerWrap");
        if (wrap) document.documentElement.style.setProperty("--composer-h", `${wrap.offsetHeight}px`);
        for (const { el, fromBottom } of anchors) {
            el.scrollTop = el.scrollHeight - el.clientHeight - fromBottom;
        }
    }

    function setAppHeight(height) {
        appliedHeight = height;
        document.documentElement.style.setProperty("--app-height", `${height}px`);
    }

    function keyboardMovers() {
        return [document.getElementById("composerWrap"), ...document.querySelectorAll("#scroller > :not([hidden])")].filter(
            (el) => el && el.offsetParent !== null,
        );
    }

    function canAnimateKeyboard() {
        return !!window.visualViewport && coarsePointer?.matches && !reduceMotion?.matches && document.activeElement?.id === "composerInput";
    }

    function finishKeyboardMove() {
        const move = keyboardMove;
        keyboardMove = null;
        move?.finish();
    }

    function moveWithOpeningKeyboard(height) {
        const shift = vvLastHeight - height;
        const els = keyboardMovers();
        const before = els.map((el) => el.getBoundingClientRect().top);
        keepScrollerBottom(() => document.body.classList.add("kb-open"));
        const wrap = document.getElementById("composerWrap");
        if (wrap) syncKeyboardBackground(wrap.getBoundingClientRect().bottom - 2);
        const anims = els.map((el, i) =>
            el.animate([{ transform: `translateY(${before[i] - el.getBoundingClientRect().top}px)` }, { transform: `translateY(${-shift}px)` }], {
                duration: KB_OPEN_MS,
                delay: KB_OPEN_DELAY_MS,
                easing: KB_OPEN_EASE,
                fill: "both",
            }),
        );
        const move = {
            height,
            finish() {
                keepScrollerBottom(() => setAppHeight(height));
                for (const a of anims) a.cancel();
                syncKeyboardBackground();
            },
        };
        keyboardMove = move;
        anims[0]?.finished.then(
            () => keyboardMove === move && finishKeyboardMove(),
            () => {
                // 중간에 취소된 애니메이션은 finishKeyboardMove가 이미 마무리했다
            },
        );
        if (!anims.length) finishKeyboardMove();
    }

    function moveWithClosingKeyboard(height) {
        const els = keyboardMovers();
        const before = els.map((el) => el.getBoundingClientRect().top);
        keepScrollerBottom(() => {
            document.body.classList.remove("kb-open");
            setAppHeight(height);
        });
        for (const [i, el] of els.entries()) {
            const from = before[i] - el.getBoundingClientRect().top;
            if (from) el.animate([{ transform: `translateY(${from}px)` }, { transform: "none" }], { duration: KB_CLOSE_MS, easing: KB_CLOSE_EASE });
        }
    }

    function gateShrink(raw, textEntry, touchVv) {
        const shrinkPending = touchVv && !textEntry && appliedHeight && raw < appliedHeight - 1 && !shrinkConfirmed;
        if (shrinkPending) {
            if (!shrinkTimer) {
                shrinkTimer = setTimeout(() => {
                    shrinkTimer = 0;
                    if (isTextEntry(document.activeElement || document.body)) return;
                    const h = Math.round(window.visualViewport?.height || window.innerHeight);
                    if (appliedHeight && h < appliedHeight - 1) {
                        shrinkConfirmed = true;
                        syncViewportHeight();
                    }
                }, SHRINK_CONFIRM_MS);
            }
            return appliedHeight; // 확정 전에는 지금 높이를 유지한다
        }
        if (shrinkTimer) {
            clearTimeout(shrinkTimer);
            shrinkTimer = 0;
            shrinkConfirmed = false;
        }
        return raw;
    }

    function syncViewportHeight() {
        if (window.scrollY) window.scrollTo(0, 0);
        const vv = window.visualViewport;
        const raw = Math.round(vv?.height || window.innerHeight);
        const textEntry = isTextEntry(document.activeElement || document.body);
        const touchVv = !!vv && coarsePointer?.matches;
        const height = gateShrink(raw, textEntry, touchVv);
        const shrinkPending = height !== raw;
        const changed = vvLastHeight && Math.abs(height - vvLastHeight) > 1;
        const kbOpen = touchVv && textEntry && !!vvFullHeight && vvFullHeight - height > 100;
        if (!vv) vvFullHeight = 0;
        if (keyboardMove && (changed || keyboardMove.height !== height)) finishKeyboardMove();
        if (changed && kbOpen && !document.body.classList.contains("kb-open") && canAnimateKeyboard()) {
            moveWithOpeningKeyboard(height);
        } else if (!keyboardMove && (changed || kbOpen !== document.body.classList.contains("kb-open"))) {
            keepScrollerBottom(() => {
                setAppHeight(height);
                document.body.classList.toggle("kb-open", kbOpen);
            });
        } else if (!keyboardMove) {
            setAppHeight(height);
        }
        vvLastHeight = height;
        if (!keyboardMove && touchVv && !textEntry && !shrinkPending) vvFullHeight = height;
        if (!keyboardMove) syncKeyboardBackground();
        if (changed) {
            clearTimeout(revealTimer);
            revealTimer = setTimeout(revealFocusedInput, REVEAL_DELAY_MS + (keyboardMove ? KB_OPEN_DELAY_MS + KB_OPEN_MS : 0));
        }
        document.body.style.transform = vv?.offsetTop ? `translateY(${Math.round(vv.offsetTop)}px)` : "";
        syncComposerHeight();
    }

    function onFocusOut(e) {
        if (e.target?.id !== "composerInput" || !document.body.classList.contains("kb-open")) return;
        if (e.relatedTarget && isTextEntry(e.relatedTarget)) return;
        if (!window.visualViewport || !coarsePointer?.matches || reduceMotion?.matches || !vvFullHeight) return;
        finishKeyboardMove();
        moveWithClosingKeyboard(vvFullHeight);
        vvLastHeight = vvFullHeight;
        syncKeyboardBackground();
    }

    function isTextEntry(el) {
        if (el.closest?.("#overlayRoot")) return false;
        if (el.isContentEditable || el.tagName === "TEXTAREA" || el.tagName === "SELECT") return true;
        return el.tagName === "INPUT" && !NON_TEXT_INPUT.test(el.type);
    }

    function revealFocusedInput() {
        const el = document.activeElement;
        if (!el || !document.body.classList.contains("kb-open") || !isTextEntry(el)) return;
        const vv = window.visualViewport;
        const vvTop = vv?.offsetTop || 0;
        const vvBottom = vvTop + (vv?.height || window.innerHeight);
        for (let box = el.parentElement; box && box !== document.body; box = box.parentElement) {
            const s = getComputedStyle(box);
            if (s.overflowY !== "auto" && s.overflowY !== "scroll") continue;
            if (box.scrollHeight <= box.clientHeight + 1) continue;
            const r = el.getBoundingClientRect();
            const b = box.getBoundingClientRect();
            const top = Math.max(b.top + box.clientTop + parseFloat(s.paddingTop), vvTop) + FOCUS_MARGIN;
            const bottom = Math.min(b.top + box.clientTop + box.clientHeight - parseFloat(s.paddingBottom), vvBottom) - FOCUS_MARGIN;
            let delta = 0;
            if (r.bottom > bottom) delta = Math.max(0, Math.min(r.bottom - bottom, r.top - top));
            else if (r.top < top) delta = r.top - top;
            if (delta) box.scrollBy({ top: delta, behavior: "smooth" });
            return;
        }
    }

    function initViewportHeight() {
        syncViewportHeight();
        window.addEventListener("resize", syncViewportHeight, { passive: true });
        window.addEventListener(
            "orientationchange",
            () => {
                vvFullHeight = 0;
                vvLastHeight = 0;
                syncViewportHeight();
            },
            { passive: true },
        );
        window.visualViewport?.addEventListener("resize", syncViewportHeight, { passive: true });
        window.visualViewport?.addEventListener("scroll", syncViewportHeight, { passive: true });
        window.addEventListener("scroll", syncViewportHeight, { passive: true });
        document.addEventListener("focusout", onFocusOut);
        document.addEventListener("focusin", () =>
            requestAnimationFrame(() => {
                revealFocusedInput();
                syncKeyboardBackground();
            }),
        );
    }

    function syncComposerHeight() {
        const el = document.getElementById("composerWrap");
        if (!el || keyboardMove) return;
        const sc = document.getElementById("scroller");
        const pinned = sc ? sc.scrollHeight - sc.scrollTop - sc.clientHeight < 64 : false;
        document.documentElement.style.setProperty("--composer-h", `${el.offsetHeight}px`);
        if (sc && pinned) requestAnimationFrame(() => (sc.scrollTop = sc.scrollHeight));
    }

    function initComposerHeight() {
        const el = document.getElementById("composerWrap");
        if (!el || !window.ResizeObserver) return;
        const ro = new ResizeObserver(syncComposerHeight);
        ro.observe(el, { box: "border-box" });
    }

    function initTouchGuard() {
        document.addEventListener(
            "touchmove",
            (e) => {
                if (e.touches.length !== 1 || e.defaultPrevented) return;
                for (let el = e.target; el && el !== document.body; el = el.parentElement) {
                    if (!(el instanceof Element)) return;
                    const s = getComputedStyle(el);
                    if ((s.overflowY === "auto" || s.overflowY === "scroll") && el.scrollHeight > el.clientHeight + 1) return;
                    if ((s.overflowX === "auto" || s.overflowX === "scroll") && el.scrollWidth > el.clientWidth + 1) return;
                }
                e.preventDefault();
            },
            { passive: false },
        );
    }

    function handleUnauthorized() {
        if (authPromptOpen) return;
        authPromptOpen = true;
        hideLoading();
        T.onboarding.showAuth("login", () => {
            authPromptOpen = false;
            boot();
        });
    }

    function scheduleOfflineRetry() {
        clearTimeout(offlineTimer);
        offlineTimer = setTimeout(async () => {
            if (!state.state.offline) return;
            try {
                await T.api.bootstrap();
            } catch (e) {
                if (e instanceof T.api.ApiError && e.status === 401) {
                    state.state.offline = false;
                    handleUnauthorized();
                    return;
                }
                offlineDelay = Math.min(offlineDelay * 2, 30_000);
                scheduleOfflineRetry();
                return;
            }
            state.state.offline = false;
            offlineDelay = 5000;
            boot();
        }, offlineDelay);
    }

    function enterOffline(err) {
        hideLoading();
        state.state.offline = true;
        state.setConn("disconnected");
        T.i18n.init(state.state.bootstrap?.language || null);
        T.notices.alert({ key: "offline", text: err ? T.api.errorText(err, t("offlineNote")) : t("offlineNote") });
        if (location.protocol !== "file:") scheduleOfflineRetry();
    }

    /* ── URL 라우팅: /a/<uuid>(채팅) · /t(할 일) · /c/<uuid>(컴퓨터). 옆 창들은 ?w= ── */
    function botUuidFromPath() {
        const m = /^\/a\/([0-9a-f-]{36})$/.exec(location.pathname || "");
        return m ? m[1] : null;
    }

    function urlParams() {
        const p = new URLSearchParams(location.search);
        return {
            q: p.get("q") || "",
            m: p.get("m") != null && !Number.isNaN(Number(p.get("m"))) ? Number(p.get("m")) : null,
            reply: p.get("reply") === "1",
        };
    }

    function consumeParams(p) {
        if (p.q) T.composer.setValue(p.q);
        const params = new URLSearchParams(location.search);
        params.delete("q");
        params.delete("m");
        params.delete("reply");
        const query = params.toString();
        T.util.replaceUrl(location.pathname + (query ? `?${query}` : "") + location.hash);
        if (p.reply) T.composer.focus?.();
    }

    function adoptLegacySettingsPath() {
        const ids = T.settingsUI.legacyIds(location.pathname);
        if (!ids) return;
        if (T.windows.idsFrom(location.search).length) return;
        try {
            history.replaceState(null, "", T.windows.urlWith("/s", ids));
        } catch {
            // 주소 갱신이 막힌 환경에서는 그대로 둔다
        }
    }

    function openSettings(tab) {
        T.settingsUI.open(tab || "model");
    }

    async function adoptTokenParam() {
        const params = new URLSearchParams(location.search);
        const token = params.get("token");
        if (!token) return;
        params.delete("token");
        const query = params.toString();
        T.util.replaceUrl(location.pathname + (query ? `?${query}` : "") + location.hash);
        const prev = T.api.getToken();
        T.api.setToken(token);
        try {
            await T.api.bootstrap();
        } catch (_) {
            T.api.setToken(prev);
        }
    }

    function fetchBootData() {
        return Promise.allSettled([
            T.api.accountState(),
            T.api.bootstrap(),
            T.api.getSettings(),
            T.api.agents(),
            T.api.conversations(),
            (() => {
                const ticket = state.todosTicket();
                return T.api.todos().then((r) => ({ ticket, r }));
            })(),
        ]);
    }

    function showAccountGate(acctR) {
        const acct = acctR.status === "fulfilled" ? acctR.value : null;
        if (!acct) return false;
        state.state.account = acct;
        if (!acct.hasAccount && !T.onboarding.setupSkipped()) {
            hideLoading();
            T.onboarding.showAuth("setup", () => boot());
            return true;
        }
        if (acct.hasAccount && !acct.authed) {
            handleUnauthorized();
            return true;
        }
        return false;
    }

    function applyBootData(bsR, settingsR, agentsR, convsR, todosR) {
        if (bsR.status === "rejected") throw bsR.reason;
        const bs = bsR.value;
        state.state.bootstrap = bs;
        state.emit("bootstrap");
        state.state.offline = false;
        T.notices.dismiss("offline");

        T.i18n.init(bs.language);

        const failed = (r) => T.notices.alert({ text: T.api.errorText(r.reason, t("errorPrefix")) });
        if (settingsR.status === "rejected") failed(settingsR);
        else if (settingsR.value && typeof settingsR.value === "object") state.setSettings(settingsR.value);
        if (agentsR.status === "rejected") failed(agentsR);
        else state.applyAgents(agentsR.value);
        if (convsR.status === "rejected") failed(convsR);
        else state.replaceConversations(convsR.value?.conversations || []);
        if (todosR.status === "rejected") {
            state.state.todosFailed = true;
            failed(todosR);
        } else state.applyTodos(todosR.value.ticket, todosR.value.r);
        return bs;
    }

    async function checkMigrationGate(token) {
        let acct;
        try {
            acct = await T.api.accountState();
        } catch (err) {
            if (err instanceof T.api.ApiError && err.status === 401) {
                handleUnauthorized();
                return true;
            }
            return false;
        }
        if (token !== bootToken) return true;
        if (acct) state.state.account = acct;
        if (acct?.hasAccount && !acct.authed) {
            handleUnauthorized();
            return true;
        }
        let migration;
        try {
            migration = await T.api.migrationState();
        } catch (err) {
            if (err instanceof T.api.ApiError && err.status === 401) {
                handleUnauthorized();
                return true;
            }
            return false;
        }
        if (token !== bootToken) return true;
        T.migrationNotice?.apply?.(migration);
        if (!migration?.needsMigration || !Array.isArray(migration.system) || !migration.system.length) return false;
        hideLoading();
        T.onboarding.showMigration(migration);
        return true;
    }

    async function boot() {
        if (location.protocol === "file:") {
            enterOffline();
            return;
        }

        try {
            await adoptTokenParam();
        } catch {
            // 토큰 파라미터 처리에 실패해도 일반 시작 흐름으로 넘어간다
        }

        const token = ++bootToken;
        adoptLegacySettingsPath();
        const pathBot = botUuidFromPath();
        if (await checkMigrationGate(token)) return;
        if (token !== bootToken) return;

        if (!booted && !painted && state.restoreSnapshot()) {
            painted = true;
            T.i18n.init(state.state.bootstrap.language);
            await showRoute(pathBot, token);
            if (token !== bootToken) return;
        }

        try {
            const [acctR, bsR, settingsR, agentsR, convsR, todosR] = await fetchBootData();
            if (token !== bootToken) return;
            if (showAccountGate(acctR)) return;
            applyBootData(bsR, settingsR, agentsR, convsR, todosR);

            booted = true;
            void T.sidebar.hydrate?.();

            await showRoute(pathBot, token);
            if (token !== bootToken) return;
            T.windows.restore();
            consumeParams(urlParams());

            T.events.connect({ fresh: true });
            prefetchThreads();
            T.notices?.refresh();
            hideLoading();

            showPostBootNotice();
        } catch (e) {
            if (token !== bootToken) return;
            if (e instanceof T.api.ApiError && e.status === 401) {
                handleUnauthorized();
                return;
            }
            enterOffline(e);
        }
    }

    function showPostBootNotice() {
        const bs = state.state.bootstrap;
        if (!bs) return;
        if (bs.configured === false && !T.settingsUI.isOpen() && !T.onboarding.isSkipped()) T.onboarding.wizard();
        else T.notifications?.offerInstallGuide?.();
    }

    async function showRoute(pathBot, token) {
        const def = T.spaces.syncFromPath();
        if (def?.id === "chat") {
            const opened = enterChat(pathBot);
            if (booted) await opened;
            else void opened;
        }
        if (token !== bootToken) return;
        T.sidebar?.syncRoute?.();
    }

    function enterChat(pathBot, options) {
        const uuid = pathBot === undefined ? botUuidFromPath() : pathBot;
        const instant = options?.instant === true;
        if (!uuid && matchMedia("(max-width: 860px)").matches) {
            if (booted && instant && options?.view === "chat" && state.state.currentId) {
                T.sidebar?.showChat?.({ animate: false });
                return Promise.resolve();
            }
            if (booted) T.sidebar?.showList?.({ animate: !instant });
            return Promise.resolve();
        }
        const target = (uuid && state.chatByUuid(uuid)) || (!uuid && state.mostRecentBot()) || null;
        if (!target) {
            if (uuid) T.util.replaceUrl("/");
            if (booted) T.sidebar?.showList?.({ animate: !instant });
            return Promise.resolve();
        }
        if (uuid) T.sidebar?.showChat?.();
        else if (booted) T.sidebar?.showList?.({ animate: !instant });
        if (target.uuid === state.state.currentId) return Promise.resolve();
        return T.chat.open(target.uuid, { params: urlParams(), replaceState: !uuid });
    }

    function prefetchThreads() {
        const conn = navigator.connection;
        if (conn?.saveData) return;
        const prefetchMax = /(2g|3g)$/.test(conn?.effectiveType || "") ? 0 : matchMedia("(pointer: coarse)").matches ? 2 : 3;
        const start = () => {
            const idle = window.requestIdleCallback || ((fn) => setTimeout(fn, 600));
            const ids = state.state.conversations.map((c) => c.id).filter((id) => state.chatByUuid(id));
            let n = 0;
            const next = () => {
                const id = ids.shift();
                if (!id || n >= prefetchMax || state.state.offline) return;
                if (state.conv(id).loaded && state.conv(id).fetchedAt) return next();
                n += 1;
                state
                    .refreshTurns(id)
                    .catch(() => {
                        /* 실패해도 다음 이벤트나 재접속 때 다시 받는다 */
                    })
                    .then(() => idle(next));
            };
            idle(next);
        };
        setTimeout(start, 2500);
    }

    /* ── 공용 라우터: 현재 경로가 가리키는 스페이스를 띄운다 ──
       경로는 스페이스(채팅, 할 일, 컴퓨터, 설정)를 정하고, 그 스페이스의 내용과 창은 ui/spaces와 ui/windows가 맞춘다. */
    async function renderRoute() {
        adoptLegacySettingsPath();
        const def = T.spaces.syncFromPath();
        if (def?.id === "chat") await enterChat();
        T.sidebar?.syncRoute?.();
    }

    window.addEventListener("popstate", () => {
        if (!booted) return;
        renderRoute();
    });

    document.addEventListener("keydown", (e) => {
        const tag = document.activeElement?.tagName;
        const typing = tag === "INPUT" || tag === "TEXTAREA" || document.activeElement?.isContentEditable;
        if (e.key === "/" && !typing && !e.metaKey && !e.ctrlKey && !e.altKey) {
            if (T.spaces?.space?.() !== "chat") return;
            const composer = document.getElementById("composerInput");
            if (!composer || composer.offsetParent === null) return;
            e.preventDefault();
            composer.focus();
        }
    });

    /* ── 시작 ───────────────────────────────────────────────── */
    function startApp() {
        initViewportHeight();
        initComposerHeight();
        initTouchGuard();
        applyTheme(storedTheme() || "dark");
        T.i18n.init(null);
        T.i18n.applyStatic();

        T.spaces?.init?.();
        T.sidebar.init();
        T.ctxmenu?.init?.();
        T.gestures?.init?.();
        T.tooltip.init();
        T.chat.init();
        T.composer.init();
        T.settingsUI.init();
        T.todosUI?.init?.();
        T.notices?.init?.();
        T.computerUI?.init?.();
        T.search?.init?.();
        if (T.notifications) T.notifications.init();

        if (startedLocked) {
            showLoading();
            T.spaces?.prebuildFromPath?.();
            if (T.spaces?.space?.() === "todos") T.todosUI?.preload?.();
            else if (T.spaces?.space?.() === "computer") T.computerUI?.preload?.();
            return;
        }
        boot();
    }

    function reloadLocalPrefs() {
        applyTheme(storedTheme() || "dark");
        T.sidebar?.reloadPrefs?.();
        T.computerUI?.reloadPrefs?.();
        T.todosUI?.reloadPrefs?.();
        T.composer?.reloadDraft?.();
    }

    function storageReadyDone() {
        reloadLocalPrefs();
        if (startedLocked) {
            boot();
            return;
        }
        if (booted) showPostBootNotice();
    }

    const startedLocked = Boolean(T.secureStorage?.isLocked?.());
    T.app = {
        applyTheme,
        applyStoredTheme: () => applyTheme(storedTheme() || "dark"),
        retryBoot: boot,
        renderRoute,
        enterChat,
        openSettings,
        handleUnauthorized,
        syncComposerHeight,
    };
    const storageReady = T.secureStorage?.whenReady?.();
    startApp();
    if (storageReady?.then) storageReady.then(storageReadyDone);
})(window.Taby);
