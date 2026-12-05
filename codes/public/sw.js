const FALLBACK_CACHE = "tabybot-shell-v5";
let CACHE = FALLBACK_CACHE;
const SHELL = "/";
const PRECACHE = [
    SHELL,
    "/manifest.webmanifest",
    "/assets/icons/icon-192.png",
    "/assets/icons/icon-512.png",
    "/assets/icons/icon-192-maskable.png",
    "/assets/icons/icon-512-maskable.png",
];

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
                /* 캐시와 메시지 전달은 최선 시도라 실패해도 동작에는 영향이 없다 */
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

async function serveVersioned(req, url) {
    const cache = await caches.open(CACHE);
    const hit = await cache.match(req);
    if (hit) return hit;
    const res = await fetch(req);
    if (res.ok) {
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

    if (req.mode === "navigate" && !/\.[a-z0-9]+$/i.test(url.pathname)) {
        event.respondWith(serveShell(event));
        return;
    }

    if (url.pathname.startsWith("/assets/") && url.searchParams.has("v")) {
        event.respondWith(serveVersioned(req, url));
        return;
    }

    event.respondWith(
        fetch(req)
            .then((res) => {
                if (res.ok) {
                    const copy = res.clone();
                    caches
                        .open(CACHE)
                        .then((c) => c.put(req, copy))
                        .catch(() => {
                            /* 캐시와 메시지 전달은 최선 시도라 실패해도 동작에는 영향이 없다 */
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
                    // 캐시와 메시지 전달은 최선 시도라 실패해도 동작에는 영향이 없다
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
