/* tabyBot 웹 클라이언트: 부트스트랩.
   테마와 i18n을 초기화하고, 모듈을 init한 뒤, bootstrap/settings/bots를 받는다.
   configured=false면 온보딩을, 401이면 로그인 화면을 띄우고, 실패하면 오프라인 모드로 간다.
   그다음 SSE를 연결한다. file:// 에서는 네트워크 시도 없이 오프라인 모드로 진입한다. */
((T) => {
    "use strict";

    const { state } = T;
    const t = (k) => T.i18n.t(k);

    const THEME_KEY = "tabybot.theme";
    let booted = false;
    // 스냅샷(로컬 캐시)으로 화면을 이미 그렸는지. 재시도 부트에서 다시 그리지 않는다.
    let painted = false;
    // 부트 재시도 중 이전 비동기 결과가 최신 화면을 덮지 않도록 한다.
    let bootToken = 0;
    // 오프라인 복구 폴링과 401 프롬프트의 중복 방지 플래그.
    let offlineTimer = 0;
    let offlineDelay = 5000;
    let authPromptOpen = false;
    // 키보드가 닫힌 상태의 visual viewport 최대 높이 (키보드 열림 감지 기준)
    let vvFullHeight = 0;
    // 이전 동기화 시점의 높이 (높이 변화 감지용)
    let vvLastHeight = 0;
    let revealTimer = 0;
    // 키보드를 따라 진행 중인 입력 바 움직임
    let keyboardMove = null;
    // 지금 --app-height에 반영된 높이(키보드 닫힘 상태에서의 축소 판정 기준)
    let appliedHeight = 0;
    // 키보드가 닫힌 상태에서 줄어든 읽기를 잠깐 지켜 보는 타이머와 그 확정 표시
    let shrinkTimer = 0;
    let shrinkConfirmed = false;
    // iOS 키보드의 움직임에 맞춘 시간과 곡선. 시뮬레이터 녹화에서 잰 키보드 윗변의 움직임을 따른다.
    const KB_OPEN_MS = 320;
    const KB_OPEN_EASE = "cubic-bezier(0.15, 0.9, 0.45, 1)";
    // iOS는 키보드가 화면에 보이기 두 프레임쯤 전에 높이를 알려 준다. 먼저 출발하면 입력 바 밑에 틈이 보인다.
    const KB_OPEN_DELAY_MS = 32;
    const KB_CLOSE_MS = 180;
    const KB_CLOSE_EASE = "cubic-bezier(0.33, 1, 0.68, 1)";
    // 키보드가 닫힌 상태에서 줄어든 읽기가 이만큼 버텨야 진짜 변화(회전 등)로 받아들인다.
    const SHRINK_CONFIRM_MS = 250;
    const reduceMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    // 가상 키보드가 있는 터치 화면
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
        // 토글 아이콘: 다크에서는 sun(라이트로 전환), 라이트에서는 moon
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
    // 키보드가 열렸을 때 화면 아래 가장자리에 실제로 보이는 요소의 배경색을 읽어 body 배경(--kb-bg)으로 쓴다.
    // 입력창 종류와 테마에 상관없이 키보드 위쪽 면과 같은 색으로 이어진다.
    // atY: 색을 고를 높이. 생략하면 보이는 화면의 아래 끝이다.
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
            // 투명은 "transparent"이거나 알파가 0인 rgba다. rgb(0, 0, 0)(불투명 검정)은 투명이 아니다.
            if (color && color !== "transparent" && !/^rgba\(.*,\s*0\)$/.test(color)) {
                root.style.setProperty("--kb-bg", color);
                return;
            }
        }
        root.style.removeProperty("--kb-bg");
    }

    // 레이아웃을 바꾸는 동안 채팅은 맨 아래 메시지가 제자리에 있게 아래쪽을 기준으로 잡는다.
    // 대화 목록은 위쪽이 기준이라 건드리지 않는다(스크롤 위치가 그대로 남는다).
    function keepScrollerBottom(change) {
        const anchors = [...document.querySelectorAll("#scroller")].map((el) => ({
            el,
            fromBottom: el.scrollHeight - el.scrollTop - el.clientHeight,
        }));
        change();
        // 입력 바 여백이 바뀌면 높이 변수도 바로 맞춘다. ResizeObserver를 기다리면 한 프레임 뒤에 내용이 밀린다.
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

    // 키보드를 따라 움직이는 것: 입력 바와 그 위의 대화 내용
    function keyboardMovers() {
        return [document.getElementById("composerWrap"), ...document.querySelectorAll("#scroller > :not([hidden])")].filter(
            (el) => el && el.offsetParent !== null,
        );
    }

    // 입력 바가 키보드와 같이 움직이게 한다. 레이아웃(높이)은 한 번만 바꾸고 움직임은 transform으로만 만든다.
    // 매 프레임 높이를 바꾸면 긴 대화 전체를 프레임마다 다시 배치해야 해서 휴대폰에서 끊긴다.
    function canAnimateKeyboard() {
        return !!window.visualViewport && coarsePointer?.matches && !reduceMotion?.matches && document.activeElement?.id === "composerInput";
    }

    function finishKeyboardMove() {
        const move = keyboardMove;
        keyboardMove = null;
        move?.finish();
    }

    // 올라올 때: iOS는 키보드가 올라오기 시작할 때 높이를 알려 준다. 앱 높이는 그대로 둔 채 입력 바와 대화를
    // 키보드 높이만큼 끌어올리고, 다 올라간 뒤에 앱 높이를 줄인다(줄인 상태로 시작하면 아래쪽이 잘려 보인다).
    function moveWithOpeningKeyboard(height) {
        const shift = vvLastHeight - height;
        const els = keyboardMovers();
        const before = els.map((el) => el.getBoundingClientRect().top);
        // 입력 바 모양(여백, 모서리)은 지금 바꾸고, 그 차이도 아래 움직임에 함께 넣는다
        keepScrollerBottom(() => document.body.classList.add("kb-open"));
        // 올라가는 동안 입력 바 밑(키보드 둘레)에 비치는 색. 다 올라간 뒤 화면 아래 끝에 올 입력 바에서 미리 고른다.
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

    // 내려갈 때: 높이를 먼저 늘리고, 입력 바와 대화를 원래 보이던 자리에서 새 자리로 내려 보낸다.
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

    // 키보드가 닫혀 있는 상태에서 줄어든 읽기가 오면 바로 믿지 않고 잠깐 지켜 본다.
    // iOS는 키보드를 닫은 뒤에도 몇 번이고 줄어든 높이를 보내므로, 이만큼 버틴 값만 진짜 변화(회전 등)로 받는다.
    // 되돌아올 때는 확정 표시를 걸어 다음 동기화가 그 높이를 받아들이게 한다. 축소가 아니면 타이머를 거둔다.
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
        // 열림 판정: 텍스트 입력 중이고 뷰포트가 확실히 줄었을 때만 키보드가 열린 것으로 본다.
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
        // 키보드 없이 확정해 적용한 높이가 기준이다(복원 높이·열림 판정·회전 뒤 재잡기).
        if (!keyboardMove && touchVv && !textEntry && !shrinkPending) vvFullHeight = height;
        // 키보드를 따라 올라가는 중에는 화면 아래 끝이 아직 대화라서 색을 다시 고르지 않는다
        if (!keyboardMove) syncKeyboardBackground();
        if (changed) {
            clearTimeout(revealTimer);
            revealTimer = setTimeout(revealFocusedInput, REVEAL_DELAY_MS + (keyboardMove ? KB_OPEN_DELAY_MS + KB_OPEN_MS : 0));
        }
        document.body.style.transform = vv?.offsetTop ? `translateY(${Math.round(vv.offsetTop)}px)` : "";
    }

    // 입력창에서 포커스가 빠지면 키보드가 내려가기 시작한다. iOS의 높이 알림은 키보드가 다 내려가고
    // 0.5초쯤 지나서야 오므로 기다리지 않고 바로 내린다. 다른 입력창으로 옮겨 가면 키보드는 그대로다.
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
            // 입력이 보이는 범위보다 크면 윗부분이 보이도록 위쪽 기준을 우선한다.
            if (r.bottom > bottom) delta = Math.max(0, Math.min(r.bottom - bottom, r.top - top));
            else if (r.top < top) delta = r.top - top;
            if (delta) box.scrollBy({ top: delta, behavior: "smooth" });
            return;
        }
    }

    function initViewportHeight() {
        syncViewportHeight();
        window.addEventListener("resize", syncViewportHeight, { passive: true });
        // 회전 시 기준 높이를 다시 잡도록 초기화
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

    // 컴포저(하단 유리 바) 높이를 CSS 변수로 동기화한다.
    // #scroller가 헤더/컴포저 아래까지 전체 높이를 차지하므로, 마지막 메시지가
    // 컴포저에 가려지지 않으려면 하단 패딩(--composer-h)이 실제 높이를 따라야 한다.
    function initComposerHeight() {
        const el = document.getElementById("composerWrap");
        if (!el || !window.ResizeObserver) return;
        const ro = new ResizeObserver(() => {
            document.documentElement.style.setProperty("--composer-h", `${el.offsetHeight}px`);
        });
        ro.observe(el);
    }

    // 스크롤 가능 영역 밖(헤더, 여백 등)에서 시작된 터치 이동을 차단한다.
    // iOS는 키보드 열림 상태에서 이런 드래그로 문서/비주얼 뷰포트를 끌어당겨
    // 화면 전체가 흔들리는 현상이 생기는데, 당김 자체를 막아 원천 차단한다.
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

    // 세션 중 401: 세션이 만료됐거나 다른 기기에서 비밀번호가 바뀌었다. 로그인 화면을
    // 띄우고 성공하면 부트를 다시 시도한다. 연속 401이 프롬프트를 중복으로 띄우지 않게 가드.
    function handleUnauthorized() {
        if (authPromptOpen) return;
        authPromptOpen = true;
        T.onboarding.showAuth("login", () => {
            authPromptOpen = false;
            boot();
        });
    }

    // 서버 다운 후 복구 감지: 주기적으로 bootstrap을 두드려 성공하면 재부팅한다.
    // 실패 시 지수 백오프(최대 30초)로 죽은 서버를 두드리지 않는다.
    function scheduleOfflineRetry() {
        clearTimeout(offlineTimer);
        offlineTimer = setTimeout(async () => {
            if (!state.state.offline) return;
            try {
                await T.api.bootstrap();
            } catch (e) {
                if (e instanceof T.api.ApiError && e.status === 401) {
                    // 서버는 살아있다. 오프라인이 아니라 인증 문제.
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
        // 오프라인은 온보딩과 무관: 마법사를 띄우지 않고 안내만 표시한다.
        state.state.offline = true;
        state.setConn("disconnected");
        // 스냅샷으로 이미 그렸다면 그 언어를 유지한다.
        T.i18n.init(state.state.bootstrap?.language || null);
        // 서버에 닿지 않는다. 확인이 필요한 일이라 경고창으로 알린다(복구되면 boot가 거둔다).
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
        };
    }

    // 1회성 q/m만 제거한다.
    function consumeParams(p) {
        if (p.q) T.composer.setValue(p.q);
        const params = new URLSearchParams(location.search);
        params.delete("q");
        params.delete("m");
        const query = params.toString();
        T.util.replaceUrl(location.pathname + (query ? `?${query}` : "") + location.hash);
    }

    // 예전 설정 주소(/s, /s/<탭>, /s/agents/<id>): 설정은 이제 창이다. 본문은 첫 화면(가장 최근 대화)으로 두고 그 창들을 연다.
    // 창들을 복원하기 전(부팅)이면 주소의 창 목록에 더해 두고, 복원한 뒤(뒤로 가기로 예전 기록에 닿음)면 바로 연다.
    function adoptLegacySettingsPath() {
        const ids = T.settingsUI.legacyIds(location.pathname);
        if (!ids) return;
        const cur = state.state.currentId;
        const path = cur && state.chatByUuid(cur) ? `/a/${encodeURIComponent(cur)}` : "/";
        if (booted) {
            T.util.replaceUrl(path);
            let from = null;
            for (const id of ids) from = T.windows.open(id, { from }) || from;
            return;
        }
        // 창 목록을 직접 정하므로 util.replaceUrl(지금 창들로 덮어쓴다)을 거치지 않는다.
        try {
            history.replaceState(null, "", T.windows.urlWith(path, [...T.windows.idsFrom(location.search), ...ids]));
        } catch {
            // 주소 갱신이 막힌 환경에서는 그대로 둔다
        }
    }

    function openSettings(tab) {
        T.settingsUI.open(tab || "model");
    }

    // ?token=을 로그인 토큰으로 받아 주소에서 지운다. 서버가 거절하면 이전 토큰으로 되돌린다.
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

    // 부트 데이터는 한 번에 병렬로 받는다. 순차 왕복은 느린 회선에서 그대로 지연이 된다.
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

    // 계정 게이트: 계정이 없으면 생성 화면(건너뛰기 가능), 있고 세션이 무효면 로그인 화면을 띄운다.
    // 화면을 띄웠으면(부트를 여기서 멈춰야 하면) true. account/state 실패는 bootstrap이 같은 오류로 처리한다.
    function showAccountGate(acctR) {
        const acct = acctR.status === "fulfilled" ? acctR.value : null;
        if (!acct) return false;
        state.state.account = acct;
        if (!acct.hasAccount && !T.onboarding.setupSkipped()) {
            T.onboarding.showAuth("setup", () => boot());
            return true;
        }
        if (acct.hasAccount && !acct.authed) {
            handleUnauthorized();
            return true;
        }
        return false;
    }

    // 받은 부트 데이터를 상태에 반영한다. 일부 요청이 실패해도 나머지는 반영하고 경고창으로 알린다.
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

    async function boot() {
        // file:// 직접 실행: 네트워크 오류 콘솔 출력 없이 오프라인 모드 진입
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
        // 경로가 가리키는 대화(없으면 가장 최근 대화)는 스냅샷 표시 전에 잡아 둔다.
        // chat.open이 주소를 /a/<uuid>로 바꾸므로 그 뒤에는 "경로 없이 열었다"를 알 수 없다.
        const pathBot = botUuidFromPath();

        // 1) 저장된 스냅샷으로 즉시 그린다(네트워크 대기 없음). 서버 응답이 오면 아래에서 덮는다.
        if (!booted && !painted && state.restoreSnapshot()) {
            painted = true;
            T.i18n.init(state.state.bootstrap.language);
            await showRoute(pathBot, token);
            if (token !== bootToken) return;
        }

        try {
            // 2) 서버에서 부트 데이터를 받아 반영한다.
            const [acctR, bsR, settingsR, agentsR, convsR, todosR] = await fetchBootData();
            if (token !== bootToken) return;
            if (showAccountGate(acctR)) return;
            const bs = applyBootData(bsR, settingsR, agentsR, convsR, todosR);

            booted = true;
            // 미리보기 채우기는 화면을 막지 않는다.
            void T.sidebar.hydrate?.();

            await showRoute(pathBot, token);
            if (token !== bootToken) return;
            // 주소에 담긴 창들을 연다. 창은 에이전트·설정·할 일을 보고 그리므로 서버 데이터를 받은 뒤에 연다.
            T.windows.restore();
            consumeParams(urlParams());

            T.events.connect({ fresh: true });
            prefetchThreads();
            // 앱을 닫아 둔 사이에 쌓인 시스템 알림을 모달로 띄운다.
            T.notices?.refresh();

            // 설정이 불완전하면 온보딩을 연다. 주소로 설정 창을 열고 들어온 경우에는 그 창을 그대로 둔다.
            if (bs.configured === false && !T.settingsUI.isOpen() && !T.onboarding.isSkipped()) T.onboarding.wizard();
            // 모바일 브라우저로 처음 열었으면 홈 화면에 추가하는 방법을 한 번 안내한다(온보딩 중에는 다음 기회로 미룬다).
            else T.notifications?.offerInstallGuide?.();
        } catch (e) {
            if (token !== bootToken) return;
            if (e instanceof T.api.ApiError && e.status === 401) {
                handleUnauthorized();
                return;
            }
            enterOffline(e);
        }
    }

    // 현재 경로에 맞는 화면을 띄운다. 스냅샷 표시와 서버 응답 반영 양쪽에서 호출된다.
    // 이미 맞는 화면이 떠 있으면 다시 열지 않는다.
    async function showRoute(pathBot, token) {
        const tr = T.todosUI?.routeFromPath?.();
        const cr = T.computerUI?.routeFromPath?.();
        // 경로가 가리키는 대화: 에이전트 스레드나 그룹 대화방. 컴퓨터 페이지는 에이전트만 가진다.
        const bot = (pathBot && state.chatByUuid(pathBot)) || (cr && state.botByUuid(cr.uuid)) || (!tr && !cr && state.mostRecentBot()) || null;
        if (bot) {
            if (bot.uuid !== state.state.currentId) {
                const opened = T.chat.open(bot.uuid, { params: urlParams() });
                // 스냅샷으로 그릴 때는 서버 재검증을 기다리지 않는다.
                if (booted) await opened;
                else void opened;
            } else if (booted) {
                // 스냅샷으로 이미 열어 둔 대화: 서버 정본으로 재검증만 한다.
                void T.chat.refreshCurrent?.();
            }
            if (token !== bootToken) return;
            if (pathBot || cr) T.sidebar.showChat?.();
            else if (!tr) T.sidebar.showList?.();
        } else if (!tr && !cr) {
            T.util.replaceUrl("/");
        }

        if (tr) {
            T.sidebar.showChat?.();
            // /t/<id>는 목록이 이미 떠 있어도 그 할 일 창을 연다(서버 응답 뒤에 다시 불려 최신 목록으로 찾는다).
            if (tr.id || !T.todosUI.isOpen?.()) T.todosUI.open({ id: tr.id || null, fromUrl: true });
        }
        if (cr && !T.computerUI.isOpen?.()) T.computerUI.open({ uuid: cr.uuid, fromUrl: true });
    }

    // 한가할 때 나머지 대화 기록을 미리 받아 둔다. 목록에서 누르면 바로 뜬다.
    // 최근 대화부터, 한 번에 하나씩(부트 직후 회선을 독점하지 않게).
    function prefetchThreads() {
        const conn = navigator.connection;
        // 데이터 절약 모드에서는 누를 때 받는다.
        if (conn?.saveData) return;
        // 2G/3G는 1개, 터치 기기는 2개, 데스크톱은 4개까지만 미리 받는다.
        // 최근 구간(40턴)만 받으므로 터치 기기에서도 두 개까지 미리 받아 둔다.
        // 느린 회선에서는 지금 보는 대화와 경쟁하지 않게 한 번에 하나씩만 요청한다.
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
        // 방금 연 대화의 첫 렌더와 겹치지 않게 잠시 뒤에 시작한다.
        setTimeout(start, 2500);
    }

    /* ── 공용 라우터: 현재 경로를 해석해 본문을 그린다 ──
       경로는 본문(대화, 할 일 목록, 컴퓨터)만 정한다. 옆 창들은 주소의 w로 T.windows가 맞추고, 본문을 바꿔도 그대로 둔다. */
    function renderRoute() {
        adoptLegacySettingsPath();
        const tr = T.todosUI?.routeFromPath?.();
        if (tr) {
            T.computerUI?.hide?.();
            T.sidebar?.showChat?.();
            T.todosUI.open({ id: tr.id || null, fromUrl: true });
            T.sidebar?.syncRoute?.();
            return;
        }
        const cr = T.computerUI?.routeFromPath?.();
        if (cr) {
            // 봇 컴퓨터 라우트: 화면 스트림 + PTY 터미널 페이지.
            T.todosUI?.hide?.();
            T.sidebar?.showChat?.();
            T.computerUI.open({ uuid: cr.uuid, fromUrl: true });
            T.sidebar?.syncRoute?.();
            return;
        }
        T.todosUI?.hide?.();
        T.computerUI?.hide?.();
        const uuid = botUuidFromPath();
        const bot = uuid && state.chatByUuid(uuid);
        if (bot && bot.uuid !== state.state.currentId) T.chat.open(bot.uuid, { replaceState: true });
        // 이미 열린 대화로 다시 들어온 경우(알림을 누르거나 목록에서 다시 고름): 그사이 놓친 내용이 있을 수 있어 정본을 다시 받는다.
        else if (bot) T.chat.refreshCurrent?.();
        // 사이드바 선택 표시(설정 행/봇 행)를 라우트에 맞춘다.
        T.sidebar?.syncRoute?.();
    }

    // 뒤/앞 탐색: 경로로 본문 복원(창 목록이 바뀐 탐색은 T.windows가 먼저 받아 처리한다)
    window.addEventListener("popstate", () => {
        if (!booted) return;
        renderRoute();
    });

    // "/" 키는 컴포저에 포커스를 준다. 입력 요소 내부와 채팅이 아닌 라우트(설정/할일/컴퓨터)에서는 무시.
    document.addEventListener("keydown", (e) => {
        const tag = document.activeElement?.tagName;
        const typing = tag === "INPUT" || tag === "TEXTAREA" || document.activeElement?.isContentEditable;
        if (e.key === "/" && !typing && !e.metaKey && !e.ctrlKey && !e.altKey) {
            if (T.todosUI?.routeFromPath?.() || T.computerUI?.routeFromPath?.()) return;
            const composer = document.getElementById("composerInput");
            if (!composer || composer.offsetParent === null) return;
            e.preventDefault();
            composer.focus();
        }
    });

    /* ── 시작 ───────────────────────────────────────────────── */
    // 함수 선언은 호이스팅되므로 모듈 의존 코드보다 먼저 노출한다.
    initViewportHeight();
    initComposerHeight();
    initTouchGuard();
    applyTheme(storedTheme() || "dark");
    T.i18n.init(null);
    T.i18n.applyStatic();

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
    if (T.notifications) T.notifications.init();

    boot();

    T.app = { applyTheme, retryBoot: boot, renderRoute, openSettings, handleUnauthorized };
})(window.Taby);
