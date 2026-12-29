const FALLBACK_CACHE = "tabybot-shell-v7";
let CACHE = FALLBACK_CACHE;
const SHELL = "/";
const CACHE_AAD = new TextEncoder().encode("tabybot-cache-v1");
const CACHE_KEY_DB = "tabybot.sw-cache.v2";
const META_ENCODER = new TextEncoder();
const META_DECODER = new TextDecoder();
let cacheKeyPromise = null;
const noop = () => undefined;
const PRECACHE = [
    SHELL,
    "/manifest.webmanifest",
    "/assets/icons/icon-192.png",
    "/assets/icons/icon-512.png",
    "/assets/icons/icon-192-maskable.png",
    "/assets/icons/icon-512-maskable.png",
];

function b64urlEncode(bytes) {
    if (typeof bytes.toBase64 === "function") return bytes.toBase64({ alphabet: "base64url", omitPadding: true });
    let binary = "";
    for (let i = 0; i < bytes.length; i += 0x8000) {
        binary += String.fromCharCode(...bytes.subarray(i, Math.min(bytes.length, i + 0x8000)));
    }
    return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function b64urlDecode(text) {
    const value = String(text || "");
    if (typeof Uint8Array.fromBase64 === "function") return Uint8Array.fromBase64(value, { alphabet: "base64url" });
    const padded = value.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((value.length + 3) % 4);
    const binary = atob(padded);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
    return out;
}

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

function openKeyDb() {
    return new Promise((resolve, reject) => {
        const req = indexedDB.open(CACHE_KEY_DB, 1);
        req.onupgradeneeded = () => req.result.createObjectStore("keys");
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
    });
}

async function readCacheKey() {
    const db = await openKeyDb();
    return new Promise((resolve) => {
        const tx = db.transaction("keys", "readonly");
        const req = tx.objectStore("keys").get("key");
        req.onsuccess = () => {
            const key = req.result;
            db.close();
            resolve(key?.type === "secret" && key?.algorithm?.name === "AES-GCM" ? key : null);
        };
        req.onerror = () => {
            db.close();
            resolve(null);
        };
    });
}

function ensureCacheKey() {
    if (!cacheKeyPromise) {
        cacheKeyPromise = (async () => {
            if (!crypto.subtle) return null;
            const saved = await readCacheKey();
            if (saved) return saved;
            const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
            const db = await openKeyDb();
            await new Promise((resolve) => {
                const tx = db.transaction("keys", "readwrite");
                tx.objectStore("keys").put(key, "key");
                tx.oncomplete = resolve;
                tx.onerror = resolve;
                tx.onabort = resolve;
            });
            db.close();
            return key;
        })().catch(() => null);
    }
    return cacheKeyPromise;
}

async function encryptResponse(res, key) {
    const body = await res.arrayBuffer();
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const cipher = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: CACHE_AAD }, key, body);
    const meta = {
        status: res.status,
        statusText: res.statusText,
        headers: [...res.headers.entries()].filter(
            ([name]) => !["content-length", "content-encoding", "transfer-encoding", "connection"].includes(name.toLowerCase()),
        ),
    };
    return new Response(cipher, {
        status: 200,
        headers: {
            "content-type": "application/octet-stream",
            "x-taby-encrypted": "1",
            "x-taby-iv": b64urlEncode(iv),
            "x-taby-meta": b64urlEncode(META_ENCODER.encode(JSON.stringify(meta))),
        },
    });
}

async function decryptResponse(res, key) {
    if (!key || res.headers.get("x-taby-encrypted") !== "1") return null;
    const metaText = res.headers.get("x-taby-meta") || "";
    const meta = JSON.parse(META_DECODER.decode(b64urlDecode(metaText)));
    const iv = b64urlDecode(res.headers.get("x-taby-iv") || "");
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv, additionalData: CACHE_AAD }, key, await res.arrayBuffer());
    return new Response(plain, {
        status: meta.status || 200,
        statusText: meta.statusText || "",
        headers: new Headers(Array.isArray(meta.headers) ? meta.headers : []),
    });
}

async function matchCache(cache, req) {
    const key = await ensureCacheKey();
    if (!key) return null;
    const hit = await cache.match(req);
    if (!hit) return null;
    try {
        return await decryptResponse(hit, key);
    } catch {
        return null;
    }
}

async function putCache(cache, req, res) {
    const key = await ensureCacheKey();
    if (!key) return;
    try {
        await cache.put(req, await encryptResponse(res, key));
    } catch {
        /* 캐시 저장 실패는 동작을 막지 않는다 */
    }
}

async function openShellCache() {
    if (CACHE === FALLBACK_CACHE) {
        const keys = await caches.keys();
        const found = keys.find((k) => k === FALLBACK_CACHE || k.startsWith(`${FALLBACK_CACHE}-`));
        if (found) CACHE = found;
    }
    return caches.open(CACHE);
}

async function warmCache() {
    await ensureCacheKey();
    const cache = await openShellCache();
    for (const url of PRECACHE) {
        try {
            const res = await fetch(url, { cache: "no-store" });
            if (res.ok) await putCache(cache, url, res.clone());
        } catch {
            /* 오프라인 워밍은 최선 시도다 */
        }
    }
}

self.addEventListener("install", (event) => {
    event.waitUntil(
        (async () => {
            CACHE = await cacheNameForShell();
            await warmCache();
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

function makeHold(event) {
    let doneCalled = false;
    let pending = 0;
    let resolve;
    const promise = new Promise((r) => {
        resolve = r;
    });
    try {
        event.waitUntil(promise);
    } catch {
        return { add: noop, done: noop };
    }
    const tryResolve = () => {
        if (doneCalled && pending === 0) resolve();
    };
    return {
        add(task) {
            pending += 1;
            Promise.resolve(task)
                .catch(noop)
                .then(() => {
                    pending -= 1;
                    tryResolve();
                });
        },
        done() {
            doneCalled = true;
            tryResolve();
        },
    };
}

async function serveShell(event, hold) {
    const cache = await openShellCache();
    try {
        const res = await fetch(event.request, { cache: "no-cache" });
        if (res.ok) hold.add(putCache(cache, SHELL, res.clone()));
        return res;
    } catch {
        // 오프라인이면 캐시로 떨어진다
    }
    const hit = await matchCache(cache, SHELL);
    if (hit) return hit;
    return fetch(event.request);
}

async function serveVersioned(req, url, hold) {
    const cache = await openShellCache();
    const hit = await matchCache(cache, req);
    if (hit) return hit;
    const res = await fetch(req);
    if (res.ok) {
        const copy = res.clone();
        hold.add(
            (async () => {
                const keys = await cache.keys();
                await Promise.all(keys.filter((k) => new URL(k.url).pathname === url.pathname).map((k) => cache.delete(k)));
                await putCache(cache, req, copy);
            })(),
        );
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
        const hold = makeHold(event);
        event.respondWith(
            serveShell(event, hold).finally(() => {
                hold.done();
            }),
        );
        return;
    }

    if (url.pathname.startsWith("/assets/") && url.searchParams.has("v")) {
        const hold = makeHold(event);
        event.respondWith(
            serveVersioned(req, url, hold).finally(() => {
                hold.done();
            }),
        );
        return;
    }

    event.respondWith(
        fetch(req)
            .then((res) => {
                if (res.ok) {
                    const copy = res.clone();
                    openShellCache()
                        .then((cache) => putCache(cache, req, copy))
                        .catch(noop);
                }
                return res;
            })
            .catch(async () => {
                const cache = await openShellCache();
                const hit = await matchCache(cache, req);
                if (hit) return hit;
                throw new Error("offline");
            }),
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
    const actions = Array.isArray(data.actions) ? data.actions.filter((action) => action?.action && action?.title) : [];
    event.waitUntil(
        self.registration.showNotification(data.title || "tabyBot", {
            body: data.body || "",
            tag: data.tag || "tabybot",
            icon: "/assets/icons/icon-192.png",
            badge: "/assets/icons/icon-192.png",
            actions,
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
        return;
    }
    if (event.data?.type === "clear-cache") {
        cacheKeyPromise = null;
        const work = Promise.all([
            caches.keys().then((keys) => Promise.all(keys.map((k) => caches.delete(k)))),
            new Promise((resolve) => {
                const req = indexedDB.deleteDatabase(CACHE_KEY_DB);
                req.onsuccess = resolve;
                req.onerror = resolve;
                req.onblocked = resolve;
            }),
        ]);
        if (event.waitUntil) event.waitUntil(work);
    }
});

self.addEventListener("notificationclick", (event) => {
    event.notification.close();
    const target = event.notification.data?.url || "/";
    const focusComposer = event.action === "reply";
    event.waitUntil(
        self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
            const existing = list.find((c) => "focus" in c);
            if (existing) {
                try {
                    existing.postMessage({ type: "sw-navigate", url: target, focusComposer });
                } catch {
                    // 캐시와 메시지 전달은 최선 시도라 실패해도 동작에는 영향이 없다
                }
                return existing.focus();
            }
            const routed = focusComposer ? `${target + (target.includes("?") ? "&" : "?")}reply=1` : target;
            const url = appToken ? `${routed + (routed.includes("?") ? "&" : "?")}token=${encodeURIComponent(appToken)}` : routed;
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
