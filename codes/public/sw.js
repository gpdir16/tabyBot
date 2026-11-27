// tabyBot 서비스 워커: 정적 셸 캐시 + 푸시 알림 표시 + 클릭 시 앱 포커스.
const FALLBACK_CACHE = "tabybot-shell-v5";
let CACHE = FALLBACK_CACHE;
// 모든 라우트(/a/<uuid>, /s/<탭> …)가 같은 index.html을 쓰므로 셸은 한 항목으로 캐시한다.
const SHELL = "/";
const PRECACHE = [
    SHELL,
    "/manifest.webmanifest",
    "/assets/icons/icon-192.png",
    "/assets/icons/icon-512.png",
    "/assets/icons/icon-192-maskable.png",
    "/assets/icons/icon-512-maskable.png",
];

// 셸의 ETag로 캐시 이름을 만든다. 이미지가 바뀌면 ETag도 바뀌므로
// 예전 셸과 예전 에셋이 남지 않고, 새 서비스워커가 옛 캐시를 지운다.
async function cacheNameForShell() {
    try {
        const res = await fetch(SHELL, { cache: "no-store" });
        const etag = String(res.headers.get("etag") || "").replace(/[^a-zA-Z0-9]/g, "");
        if (etag) return `${FALLBACK_CACHE}-${etag}`;
    } catch {
        // 오프라인 설치면 고정 이름을 쓴다
    }
    return FALLBACK_CACHE;
}

self.addEventListener("install", (event) => {
    event.waitUntil(
        (async () => {
            CACHE = await cacheNameForShell();
            const cache = await caches.open(CACHE);
            await cache.addAll(PRECACHE).catch(() => {
                /* 캐시·메시지 전달은 최선 시도라 실패해도 동작에는 영향이 없다 */
            });
            await self.skipWaiting();
        })(),
    );
});

self.addEventListener("activate", (event) => {
    event.waitUntil(
        caches
            .keys()
            .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
            .then(() => self.clients.claim()),
    );
});

// 셸(HTML)은 네트워크 우선이다. 예전에는 캐시를 먼저 돌려줘서, 새 이미지를 올려도
// 첫 화면이 옛 index.html(옛 에셋 버전)을 쓰고 성능 수정이 적용되지 않았다.
async function serveShell(event) {
    const cache = await caches.open(CACHE);
    try {
        const res = await fetch(event.request, { cache: "no-cache" });
        if (res.ok) {
            await cache.put(SHELL, res.clone());
            return res;
        }
    } catch {
        // 오프라인이면 캐시로 떨어진다
    }
    return (await cache.match(SHELL)) || fetch(event.request);
}

// 버전이 붙은 에셋(/assets/...?v=)은 내용이 바뀌면 URL이 바뀌므로 캐시 우선이 안전하다.
async function serveVersioned(req, url) {
    const cache = await caches.open(CACHE);
    const hit = await cache.match(req);
    if (hit) return hit;
    const res = await fetch(req);
    if (res.ok) {
        // 같은 파일의 옛 버전 항목은 지운다.
        const keys = await cache.keys();
        await Promise.all(keys.filter((k) => new URL(k.url).pathname === url.pathname).map((k) => cache.delete(k)));
        await cache.put(req, res.clone());
    }
    return res;
}

self.addEventListener("fetch", (event) => {
    const req = event.request;
    if (req.method !== "GET") return;
    const url = new URL(req.url);
    if (url.origin !== self.location.origin) return;
    if (url.pathname.startsWith("/api/")) return;

    // 앱 라우트로의 이동만 셸로 답한다. 파일을 직접 연 경우(확장자 있음)는 아래 일반 경로로 간다.
    if (req.mode === "navigate" && !/\.[a-z0-9]+$/i.test(url.pathname)) {
        event.respondWith(serveShell(event));
        return;
    }

    if (url.pathname.startsWith("/assets/") && url.searchParams.has("v")) {
        event.respondWith(serveVersioned(req, url));
        return;
    }

    // 버전 없는 정적 파일은 네트워크 우선. 캐시 우선이면 고친 클라이언트가 영원히 안 내려간다.
    event.respondWith(
        fetch(req)
            .then((res) => {
                if (res.ok) {
                    const copy = res.clone();
                    caches
                        .open(CACHE)
                        .then((c) => c.put(req, copy))
                        .catch(() => {
                            /* 캐시·메시지 전달은 최선 시도라 실패해도 동작에는 영향이 없다 */
                        });
                }
                return res;
            })
            .catch(() => caches.match(req)),
    );
});

self.addEventListener("push", (event) => {
    let data = { title: "tabyBot", body: "", tag: "tabybot", url: "/" };
    try {
        if (event.data) data = { ...data, ...event.data.json() };
    } catch {
        try {
            data.body = event.data ? event.data.text() : "";
        } catch {
            // 페이로드 없음
        }
    }
    // 받은 푸시는 언제나 알림으로 띄운다. iOS/Safari는 알림 없이 끝난 푸시가 세 번 쌓이면 구독을 끊는다.
    // 앱을 보고 있는 기기로는 서버가 애초에 보내지 않는다(push.js의 foreground).
    event.waitUntil(
        self.registration.showNotification(data.title || "tabyBot", {
            body: data.body || "",
            tag: data.tag || "tabybot",
            icon: "/assets/icons/icon-192.png",
            badge: "/assets/icons/icon-192.png",
            data: { url: data.url || "/" },
        }),
    );
});

let appToken = "";
let appDevice = "";

self.addEventListener("message", (event) => {
    if (event.data?.type === "auth-token") {
        appToken = String(event.data.token || "");
        appDevice = String(event.data.device || "");
    }
});

self.addEventListener("notificationclick", (event) => {
    event.notification.close();
    const target = event.notification.data?.url || "/";
    event.waitUntil(
        self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
            const existing = list.find((c) => "focus" in c);
            if (existing) {
                try {
                    existing.postMessage({ type: "sw-navigate", url: target });
                } catch {
                    // 캐시·메시지 전달은 최선 시도라 실패해도 동작에는 영향이 없다
                }
                return existing.focus();
            }
            const url = appToken ? `${target + (target.includes("?") ? "&" : "?")}token=${encodeURIComponent(appToken)}` : target;
            if (self.clients.openWindow) return self.clients.openWindow(url);
        }),
    );
});

self.addEventListener("pushsubscriptionchange", (event) => {
    const b64ToBytes = (b64) => {
        const pad = "=".repeat((4 - (b64.length % 4)) % 4);
        const raw = atob((b64 + pad).replace(/-/g, "+").replace(/_/g, "/"));
        const out = new Uint8Array(raw.length);
        for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
        return out;
    };
    const auth = appToken ? { Authorization: `Bearer ${appToken}` } : {};
    event.waitUntil(
        (async () => {
            const cfg = await fetch("/api/push/config", { headers: auth }).then((r) => (r.ok ? r.json() : null));
            if (!cfg?.publicKey) return;
            const sub = await self.registration.pushManager.subscribe({
                userVisibleOnly: true,
                applicationServerKey: b64ToBytes(cfg.publicKey),
            });
            await fetch("/api/push/subscribe", {
                method: "POST",
                headers: { "Content-Type": "application/json", ...auth },
                body: JSON.stringify({ ...sub.toJSON(), deviceId: appDevice }),
            });
        })().catch(() => {
            /* 푸시 구독 갱신은 최선 시도라 실패해도 다음 기회에 다시 한다 */
        }),
    );
});
