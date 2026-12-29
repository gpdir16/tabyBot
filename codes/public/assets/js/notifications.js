/* tabyBot 웹 클라이언트: PWA 알림과 설치 안내. */
((T) => {
    "use strict";

    const KEY = "tabybot.notify.enabled";
    let swReg = null;
    let deferredInstall = null;
    const GUIDE_KEY = "tabybot.installGuide.shown";
    const GUIDE_WAIT_MS = 3000;
    let guideTimer = 0;
    const PRESENCE_MS = 20000;
    const DEVICE_KEY = "tabybot.push.device";
    const clientId = crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    let pushEndpoint = "";

    function deviceId() {
        try {
            const saved = localStorage.getItem(DEVICE_KEY);
            if (saved) return saved;
            const made = clientId;
            localStorage.setItem(DEVICE_KEY, made);
            return made;
        } catch (_) {
            return clientId; // 저장소를 못 쓰면 매번 새 구독이 된다
        }
    }

    function enabled() {
        try {
            return localStorage.getItem(KEY) === "1";
        } catch (_) {
            return false;
        }
    }

    function reportPresence(visible = !document.hidden) {
        if (!pushEndpoint) return;
        T.api.pushPresence(pushEndpoint, clientId, visible).catch(() => {
            /* 유실돼도 서버가 잠시 뒤 숨겨진 것으로 보고 푸시를 다시 보낸다 */
        });
    }

    function persist(on) {
        try {
            localStorage.setItem(KEY, on ? "1" : "0");
        } catch {
            // 저장소를 쓸 수 없는 환경(사생활 보호 모드 등)에서는 저장하지 않고 넘어간다
        }
    }

    function urlBase64ToUint8Array(b64) {
        const pad = "=".repeat((4 - (b64.length % 4)) % 4);
        const raw = atob((b64 + pad).replace(/-/g, "+").replace(/_/g, "/"));
        const out = new Uint8Array(raw.length);
        for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
        return out;
    }

    let hadController = Boolean(navigator.serviceWorker?.controller);
    navigator.serviceWorker?.addEventListener?.("controllerchange", () => {
        if (!hadController) {
            hadController = true;
            return;
        }
        location.reload();
    });

    async function registerSw() {
        if (!("serviceWorker" in navigator) || location.protocol === "file:") return null;
        try {
            swReg = await navigator.serviceWorker.register("/sw.js", { scope: "/" });
            return swReg;
        } catch (_) {
            return null;
        }
    }

    async function waitForController(ms = 10000) {
        if (navigator.serviceWorker.controller) return true;
        if (!(await navigator.serviceWorker.ready.catch(() => null))?.active) return false;
        if (navigator.serviceWorker.controller) return true;
        return new Promise((resolve) => {
            const done = () => {
                clearTimeout(timer);
                navigator.serviceWorker.removeEventListener("controllerchange", done);
                resolve(Boolean(navigator.serviceWorker.controller));
            };
            const timer = setTimeout(done, ms);
            navigator.serviceWorker.addEventListener("controllerchange", done);
        });
    }

    async function ensurePush() {
        if (!enabled() || !swReg || !window.isSecureContext || !swReg.pushManager) return false;
        if (typeof Notification === "undefined" || Notification.permission !== "granted") return false;
        try {
            const cfg = await T.api.pushConfig();
            if (!cfg?.publicKey) return false;
            if (!(await waitForController())) return false;
            let sub = await swReg.pushManager.getSubscription();
            if (sub?.options?.applicationServerKey) {
                const cur = new Uint8Array(sub.options.applicationServerKey);
                const want = urlBase64ToUint8Array(cfg.publicKey);
                const same = cur.length === want.length && cur.every((b, i) => b === want[i]);
                if (!same) {
                    try {
                        await T.api.pushUnsubscribe(sub.toJSON());
                    } catch {
                        // 구독 해제 실패는 무시한다. 다음 구독 때 서버가 정리한다
                    }
                    try {
                        await sub.unsubscribe();
                    } catch {
                        // 이미 닫혔거나 정리된 대상이면 무시한다
                    }
                    sub = null;
                }
            }
            if (!sub) {
                sub = await swReg.pushManager.subscribe({
                    userVisibleOnly: true,
                    applicationServerKey: urlBase64ToUint8Array(cfg.publicKey),
                });
            }
            await T.api.pushSubscribe({ ...sub.toJSON(), deviceId: deviceId() });
            pushEndpoint = sub.endpoint;
            reportPresence();
            return true;
        } catch (err) {
            console.warn("tabyBot: push subscribe failed:", err?.name || err?.message || err);
            return false;
        }
    }

    let retryTimer = 0;
    let retryMs = 5000;
    function retryPush() {
        if (retryTimer) return;
        retryTimer = setTimeout(async () => {
            retryTimer = 0;
            if (await ensurePush()) return;
            if (!enabled()) return;
            retryMs = Math.min(retryMs * 2, 5 * 60 * 1000);
            retryPush();
        }, retryMs);
    }

    async function disablePush() {
        pushEndpoint = "";
        clearTimeout(retryTimer);
        retryTimer = 0;
        if (!swReg?.pushManager) return;
        try {
            const sub = await swReg.pushManager.getSubscription();
            if (!sub) return;
            try {
                await T.api.pushUnsubscribe(sub.toJSON());
            } catch {
                // 구독 해제 실패는 무시한다. 다음 구독 때 서버가 정리한다
            }
            await sub.unsubscribe();
        } catch {
            // 이미 닫혔거나 정리된 대상이면 무시한다
        }
    }

    async function setOn(on) {
        if (on) {
            if (typeof Notification === "undefined") return false;
            const perm = Notification.permission === "granted" ? "granted" : await Notification.requestPermission();
            if (perm !== "granted") {
                persist(false);
                return false;
            }
            persist(true);
            if (!(await ensurePush())) retryPush();
            return true;
        }
        persist(false);
        await disablePush();
        if (navigator.clearAppBadge)
            navigator.clearAppBadge().catch(() => {
                /* 배지 API를 쓸 수 없는 환경이면 무시한다 */
            });
        return false;
    }

    function show(title, body, tag, url) {
        if (!enabled() || typeof Notification === "undefined" || Notification.permission !== "granted") return;
        if (!document.hidden && document.hasFocus()) return;
        const opts = {
            body: body || "",
            tag: tag || "tabybot",
            icon: "/assets/icons/icon-192.png",
            badge: "/assets/icons/icon-192.png",
            data: { url: url || "/" },
        };
        if (/^\/a\//.test(url || "")) opts.actions = [{ action: "reply", title: T.i18n.t("reply") }];
        if (swReg) {
            swReg.showNotification(title || "tabyBot", opts);
        } else {
            const n = new Notification(title || "tabyBot", opts);
            n.onclick = () => {
                window.focus();
                if (url) location.href = url;
            };
        }
        if (navigator.setAppBadge)
            navigator.setAppBadge(1).catch(() => {
                /* 배지 API를 쓸 수 없는 환경이면 무시한다 */
            });
    }

    function isStandalone() {
        return window.matchMedia("(display-mode: standalone)").matches || window.navigator.standalone === true;
    }

    function isIos() {
        return /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
    }

    function mobilePlatform() {
        if (isIos()) return "ios";
        if (/Android/i.test(navigator.userAgent)) return /Firefox/i.test(navigator.userAgent) ? "firefox" : "android";
        return null;
    }

    function canGuideInstall() {
        return Boolean(mobilePlatform()) && !isStandalone();
    }

    function showInstallGuide() {
        const platform = mobilePlatform();
        if (!platform || isStandalone()) return;
        const t = (k) => T.i18n.t(k);
        const text = deferredInstall
            ? t("installGuidePrompt")
            : t({ ios: "installGuideIos", firefox: "installGuideFirefox", android: "installGuideAndroid" }[platform]);
        T.notices.alert({
            key: "install-guide",
            title: t("installGuideTitle"),
            text,
            actions: deferredInstall ? [{ label: t("installApp"), run: () => void promptInstall() }] : [],
        });
    }

    function guideShown() {
        try {
            return localStorage.getItem(GUIDE_KEY) === "1";
        } catch (_) {
            // 저장소를 못 쓰면 매번 띄우지 않도록 이미 본 것으로 친다
            return true;
        }
    }

    function showGuideOnce() {
        clearTimeout(guideTimer);
        guideTimer = 0;
        if (guideShown() || !canGuideInstall()) return;
        try {
            localStorage.setItem(GUIDE_KEY, "1");
        } catch {
            // 저장하지 못해도 이번 안내는 띄운다
        }
        showInstallGuide();
    }

    function offerInstallGuide() {
        if (guideTimer || guideShown() || !canGuideInstall()) return;
        if (deferredInstall) showGuideOnce();
        else guideTimer = setTimeout(showGuideOnce, GUIDE_WAIT_MS);
    }

    function support() {
        if (typeof Notification === "undefined") {
            if (isIos() && !isStandalone()) return "ios-install";
            if (!window.isSecureContext) return "insecure";
            return "unsupported";
        }
        return Notification.permission === "denied" ? "denied" : "ok";
    }

    async function promptInstall() {
        if (!deferredInstall) return false;
        deferredInstall.prompt();
        const choice = await deferredInstall.userChoice;
        deferredInstall = null;
        T.state.emit("pwa", { installable: false });
        return choice.outcome === "accepted";
    }

    function syncAuth() {
        try {
            const tk = localStorage.getItem("tabybot.web.token") || "";
            if (swReg?.active) swReg.active.postMessage({ type: "auth-token", token: tk, device: deviceId() });
            if (tk && enabled()) void ensurePush().then((ok) => ok || retryPush());
        } catch {
            // 저장소를 쓸 수 없는 환경(사생활 보호 모드 등)에서는 저장하지 않고 넘어간다
        }
    }

    function init() {
        void registerSw().then(async () => {
            syncAuth();
            if (enabled() && !(await ensurePush())) retryPush();
        });
        window.addEventListener("online", () => {
            if (enabled()) void ensurePush().then((ok) => ok || retryPush());
        });
        navigator.serviceWorker?.addEventListener?.("message", (ev) => {
            if (ev.data?.type === "shell-updated") {
                T.notices.alert({
                    key: "app-updated",
                    text: T.i18n.t("appUpdated"),
                    actions: [{ label: T.i18n.t("appReload"), run: () => location.reload() }],
                });
                return;
            }
            const url = ev.data?.type === "sw-navigate" ? String(ev.data.url || "") : "";
            if (!url?.startsWith("/") || url.startsWith("//")) return;
            if (location.pathname + location.search !== T.windows.urlWith(url)) T.util.pushUrl(url);
            const routed = T.app?.renderRoute?.();
            if (ev.data?.focusComposer) Promise.resolve(routed).then(() => T.composer?.focus?.());
        });
        window.addEventListener("beforeinstallprompt", (e) => {
            e.preventDefault();
            deferredInstall = e;
            T.state.emit("pwa", { installable: true });
            if (guideTimer) showGuideOnce();
        });
        window.addEventListener("appinstalled", () => {
            deferredInstall = null;
            T.state.emit("pwa", { installable: false });
        });
        document.addEventListener("visibilitychange", () => {
            reportPresence();
            if (!document.hidden && navigator.clearAppBadge)
                navigator.clearAppBadge().catch(() => {
                    /* 배지 API를 쓸 수 없는 환경이면 무시한다 */
                });
        });
        window.addEventListener("pagehide", () => reportPresence(false));
        setInterval(() => {
            if (!document.hidden) reportPresence();
        }, PRESENCE_MS);
    }

    async function testPush() {
        if (!(await ensurePush())) return { ok: false, status: 0 };
        try {
            const r = await T.api.pushTest(pushEndpoint);
            if (r?.sent !== true) return { ok: false, delivered: false, status: r?.status || 0 };
            return { ok: true, delivered: await waitForNotification(r.tag, 12000), status: r.status || 0 };
        } catch (err) {
            return { ok: false, delivered: false, status: err?.status || 0 };
        }
    }

    async function waitForNotification(tag, ms) {
        if (!tag) return false;
        const deadline = Date.now() + ms;
        while (Date.now() < deadline) {
            try {
                const list = await swReg.getNotifications({ includeTriggered: true });
                if (list.some((n) => n.tag === tag)) return true;
            } catch {
                // 알림 목록을 못 읽는 브라우저면 서버 쪽 결과만 보여 준다
            }
            await new Promise((resolve) => setTimeout(resolve, 500));
        }
        return false;
    }

    T.notifications = {
        init,
        show,
        setOn,
        enabled,
        support,
        syncAuth,
        testPush,
        dropPush: disablePush,
        canInstall: () => Boolean(deferredInstall) && !isStandalone(),
        canGuideInstall,
        promptInstall,
        showInstallGuide,
        offerInstallGuide,
    };
})(window.Taby);
