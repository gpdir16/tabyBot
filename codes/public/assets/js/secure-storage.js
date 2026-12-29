((T) => {
    "use strict";

    const Crypto = globalThis.TabySecureCrypto;
    const META_KEY = "tabybot.secure.meta";
    const ENC_PREFIX = "enc1:";
    const ASYNC_PREFIX = "enc2:";
    const COOKIE_PREFIX = "c1.";
    const PBKDF2_ITERATIONS = 250000;
    const LOCK_PASSWORD_DIGITS = 6;

    const AAD_LOCK = Crypto.utf8Encode("tabybot-lock-v1");
    const AAD_STORAGE = Crypto.utf8Encode("tabybot-storage-v1\u0000");
    const AAD_SESSION = Crypto.utf8Encode("tabybot-session-v1\u0000");
    const AAD_COOKIE = Crypto.utf8Encode("tabybot-cookie-v1\u0000");
    const AAD_ID = Crypto.utf8Encode("tabybot-id-v1\u0000");
    const AAD_ASYNC = Crypto.utf8Encode("tabybot-async-v1\u0000");

    let nativeLocal = null;
    let nativeSession = null;
    let raw = null;
    let rawCookieGet = null;
    let rawCookieSet = null;
    let keyBytes = null;
    let asyncKeyFor = null;
    let asyncKeyPromise = null;
    let lockEnabled = false;
    let locked = false;
    let meta = null;
    let readyResolved = false;
    let resolveReady = null;
    const ready = new Promise((resolve) => {
        resolveReady = resolve;
    });
    const localCache = new Map();
    const sessionCache = new Map();
    const localWriteTickets = new Map();
    let writeTicket = 0;
    const changeListeners = new Set();
    let lockScreen = null;
    let lockKeyListener = null;
    let lockResetTimer = 0;

    function codedError(code) {
        const err = new Error(code);
        err.code = code;
        return err;
    }

    function rawLocalGet(key) {
        return raw.getItem.call(nativeLocal, key);
    }

    function rawLocalSet(key, value) {
        raw.setItem.call(nativeLocal, key, value);
    }

    function rawLocalRemove(key) {
        raw.removeItem.call(nativeLocal, key);
    }

    function rawLocalKeys() {
        const keys = [];
        const length = raw.length.call(nativeLocal);
        for (let i = 0; i < length; i += 1) {
            const key = raw.key.call(nativeLocal, i);
            if (key && key !== META_KEY) keys.push(key);
        }
        return keys;
    }

    function rawSessionGet(key) {
        return raw.getItem.call(nativeSession, key);
    }

    function rawSessionSet(key, value) {
        raw.setItem.call(nativeSession, key, value);
    }

    function rawSessionRemove(key) {
        raw.removeItem.call(nativeSession, key);
    }

    function rawSessionKeys() {
        const keys = [];
        const length = raw.length.call(nativeSession);
        for (let i = 0; i < length; i += 1) {
            const key = raw.key.call(nativeSession, i);
            if (key) keys.push(key);
        }
        return keys;
    }

    function aad(prefix, name) {
        return Crypto.concat(prefix, Crypto.utf8Encode(String(name)));
    }

    function encodeLocal(name, value) {
        return ENC_PREFIX + Crypto.b64urlEncode(Crypto.seal(keyBytes, Crypto.utf8Encode(value), aad(AAD_STORAGE, name)));
    }

    function decodeLocal(name, stored) {
        if (!stored.startsWith(ENC_PREFIX)) return stored;
        const sealed = Crypto.b64urlDecode(stored.slice(ENC_PREFIX.length));
        return Crypto.utf8Decode(Crypto.open(keyBytes, sealed, aad(AAD_STORAGE, name)));
    }

    function encodeSession(name, value) {
        return ENC_PREFIX + Crypto.b64urlEncode(Crypto.seal(keyBytes, Crypto.utf8Encode(value), aad(AAD_SESSION, name)));
    }

    function decodeSession(name, stored) {
        if (!stored.startsWith(ENC_PREFIX)) return stored;
        const sealed = Crypto.b64urlDecode(stored.slice(ENC_PREFIX.length));
        return Crypto.utf8Decode(Crypto.open(keyBytes, sealed, aad(AAD_SESSION, name)));
    }

    function encodeCookie(name, value) {
        return COOKIE_PREFIX + Crypto.b64urlEncode(Crypto.seal(keyBytes, Crypto.utf8Encode(value), aad(AAD_COOKIE, name)));
    }

    function decodeCookie(name, stored) {
        if (!stored.startsWith(COOKIE_PREFIX)) return stored;
        const sealed = Crypto.b64urlDecode(stored.slice(COOKIE_PREFIX.length));
        return Crypto.utf8Decode(Crypto.open(keyBytes, sealed, aad(AAD_COOKIE, name)));
    }

    function parseMeta(text) {
        if (!text) return null;
        try {
            const value = JSON.parse(text);
            if (value?.v !== 1) return null;
            if (typeof value.key === "string") {
                const key = Crypto.b64urlDecode(value.key);
                if (key.length === 32) return { v: 1, key };
            }
            if (value.lock && typeof value.lock.salt === "string" && typeof value.lock.blob === "string") {
                const iterations = Number(value.lock.iter) || 0;
                if (iterations > 0) {
                    return {
                        v: 1,
                        lock: {
                            salt: Crypto.b64urlDecode(value.lock.salt),
                            iter: iterations,
                            blob: Crypto.b64urlDecode(value.lock.blob),
                            digits: Number(value.lock.digits) === LOCK_PASSWORD_DIGITS ? LOCK_PASSWORD_DIGITS : 0,
                        },
                    };
                }
            }
        } catch {
            return null;
        }
        return null;
    }

    function saveMeta(next) {
        meta = next;
        if (next.key) {
            rawLocalSet(META_KEY, JSON.stringify({ v: 1, key: Crypto.b64urlEncode(next.key) }));
        } else {
            rawLocalSet(
                META_KEY,
                JSON.stringify({
                    v: 1,
                    lock: {
                        salt: Crypto.b64urlEncode(next.lock.salt),
                        iter: next.lock.iter,
                        blob: Crypto.b64urlEncode(next.lock.blob),
                        digits: next.lock.digits || 0,
                    },
                }),
            );
        }
    }

    function nextLocalWriteTicket(name) {
        writeTicket += 1;
        const ticket = writeTicket;
        localWriteTickets.set(name, ticket);
        return ticket;
    }

    function asyncStorageKey() {
        if (!keyBytes || !globalThis.crypto?.subtle) return null;
        if (asyncKeyFor !== keyBytes) {
            asyncKeyFor = keyBytes;
            asyncKeyPromise = globalThis.crypto.subtle
                .importKey("raw", keyBytes, { name: "AES-GCM" }, false, ["encrypt", "decrypt"])
                .catch(() => null);
        }
        return asyncKeyPromise;
    }

    function asyncAad(kind, name) {
        return aad(AAD_ASYNC, `${kind}:${name}`);
    }

    async function encodeLocalAsync(name, value) {
        const key = await asyncStorageKey();
        if (!key) return null;
        const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
        const cipher = await globalThis.crypto.subtle.encrypt(
            { name: "AES-GCM", iv, additionalData: asyncAad("local", name) },
            key,
            Crypto.utf8Encode(value),
        );
        return ASYNC_PREFIX + Crypto.b64urlEncode(Crypto.concat(iv, new Uint8Array(cipher)));
    }

    async function decodeLocalAsync(name, stored) {
        const key = await asyncStorageKey();
        if (!key) return null;
        const bytes = Crypto.b64urlDecode(stored.slice(ASYNC_PREFIX.length));
        if (bytes.length < 12 + 16) return null;
        const plain = await globalThis.crypto.subtle.decrypt(
            { name: "AES-GCM", iv: bytes.subarray(0, 12), additionalData: asyncAad("local", name) },
            key,
            bytes.subarray(12),
        );
        return Crypto.utf8Decode(new Uint8Array(plain));
    }

    async function preloadLocalValues() {
        if (!keyBytes || locked) return;
        const names = [];
        for (const name of rawLocalKeys()) {
            let stored;
            try {
                stored = rawLocalGet(name);
            } catch {
                continue;
            }
            if (typeof stored === "string" && stored.startsWith(ASYNC_PREFIX)) names.push(name);
        }
        if (!names.length || !globalThis.crypto?.subtle) return;
        for (const name of names) {
            let stored;
            try {
                stored = rawLocalGet(name);
            } catch {
                continue;
            }
            if (!stored?.startsWith(ASYNC_PREFIX)) continue;
            try {
                const plain = await decodeLocalAsync(name, stored);
                if (typeof plain === "string" && !localCache.has(name)) localCache.set(name, plain);
            } catch {
                /* 복호화할 수 없는 값은 읽지 않는다 */
            }
        }
    }

    function migratePlaintextLocal() {
        if (!keyBytes) return;
        for (const name of rawLocalKeys()) {
            let value;
            try {
                value = rawLocalGet(name);
            } catch {
                continue;
            }
            if (value == null || value.startsWith(ENC_PREFIX) || value.startsWith(ASYNC_PREFIX)) continue;
            try {
                rawLocalSet(name, encodeLocal(name, value));
            } catch {
                /* 저장소에 자리가 없으면 기존 값을 그대로 둔다 */
            }
        }
    }

    function migratePlaintextSession() {
        if (!keyBytes) return;
        for (const name of rawSessionKeys()) {
            let value;
            try {
                value = rawSessionGet(name);
            } catch {
                continue;
            }
            if (value == null || value.startsWith(ENC_PREFIX)) continue;
            try {
                rawSessionSet(name, encodeSession(name, value));
            } catch {
                /* 저장소에 자리가 없으면 기존 값을 그대로 둔다 */
            }
        }
    }

    function localGetItem(name) {
        const key = String(name);
        if (key === META_KEY) return null;
        if (locked || !keyBytes) return null;
        if (localCache.has(key)) return localCache.get(key);
        const stored = rawLocalGet(key);
        if (stored == null) return null;
        if (stored.startsWith(ASYNC_PREFIX)) return null;
        let value;
        try {
            value = decodeLocal(key, stored);
        } catch {
            return null;
        }
        if (!stored.startsWith(ENC_PREFIX)) {
            nextLocalWriteTicket(key);
            try {
                rawLocalSet(key, encodeLocal(key, value));
            } catch {
                /* 마이그레이션 실패 시 평문으로 계속 읽는다 */
            }
        }
        localCache.set(key, value);
        return value;
    }

    function localSetItem(name, value) {
        const key = String(name);
        if (key === META_KEY || locked || !keyBytes) return;
        const plain = String(value);
        nextLocalWriteTicket(key);
        rawLocalSet(key, encodeLocal(key, plain));
        localCache.set(key, plain);
    }

    function localRemoveItem(name) {
        const key = String(name);
        if (key === META_KEY) return;
        nextLocalWriteTicket(key);
        localCache.delete(key);
        rawLocalRemove(key);
    }

    function localClear() {
        localCache.clear();
        writeTicket += 1;
        localWriteTickets.clear();
        if (nativeLocal) raw.clear.call(nativeLocal);
        if (meta) saveMeta(meta);
    }

    function setItemAsync(name, value) {
        const key = String(name);
        if (key === META_KEY || locked || !keyBytes) return Promise.resolve(false);
        const plain = String(value);
        localCache.set(key, plain);
        const ticket = nextLocalWriteTicket(key);
        return (async () => {
            let encoded = null;
            try {
                encoded = await encodeLocalAsync(key, plain);
            } catch {
                encoded = null;
            }
            if (locked || !keyBytes || localWriteTickets.get(key) !== ticket) return false;
            if (!encoded) {
                rawLocalSet(key, encodeLocal(key, plain));
                return true;
            }
            rawLocalSet(key, encoded);
            return true;
        })().catch(() => false);
    }

    function localKey(index) {
        if (locked) return null;
        const keys = rawLocalKeys();
        return keys[Number(index)] ?? null;
    }

    function localLength() {
        if (locked) return 0;
        return rawLocalKeys().length;
    }

    function sessionGetItem(name) {
        const key = String(name);
        if (locked || !keyBytes) return null;
        if (sessionCache.has(key)) return sessionCache.get(key);
        const stored = rawSessionGet(key);
        if (stored == null) return null;
        let value;
        try {
            value = decodeSession(key, stored);
        } catch {
            return null;
        }
        if (!stored.startsWith(ENC_PREFIX)) {
            try {
                rawSessionSet(key, encodeSession(key, value));
            } catch {
                /* 마이그레이션 실패 시 평문으로 계속 읽는다 */
            }
        }
        sessionCache.set(key, value);
        return value;
    }

    function sessionSetItem(name, value) {
        const key = String(name);
        if (locked || !keyBytes) return;
        const plain = String(value);
        rawSessionSet(key, encodeSession(key, plain));
        sessionCache.set(key, plain);
    }

    function sessionRemoveItem(name) {
        const key = String(name);
        sessionCache.delete(key);
        rawSessionRemove(key);
    }

    function sessionClear() {
        sessionCache.clear();
        if (nativeSession) raw.clear.call(nativeSession);
    }

    function sessionKey(index) {
        if (locked) return null;
        return rawSessionKeys()[Number(index)] ?? null;
    }

    function sessionLength() {
        if (locked) return 0;
        return rawSessionKeys().length;
    }

    function installStoragePatch() {
        const proto = Object.getPrototypeOf(nativeLocal);
        const originalGet = proto.getItem;
        const originalSet = proto.setItem;
        const originalRemove = proto.removeItem;
        const originalClear = proto.clear;
        const originalKey = proto.key;
        const lengthDesc = Object.getOwnPropertyDescriptor(proto, "length");
        raw = {
            getItem: originalGet,
            setItem: originalSet,
            removeItem: originalRemove,
            clear: originalClear,
            key: originalKey,
            length: lengthDesc?.get,
        };
        proto.getItem = function (name) {
            if (this === nativeLocal) return localGetItem(name);
            if (this === nativeSession) return sessionGetItem(name);
            return originalGet.call(this, name);
        };
        proto.setItem = function (name, value) {
            if (this === nativeLocal) return localSetItem(name, value);
            if (this === nativeSession) return sessionSetItem(name, value);
            return originalSet.call(this, name, value);
        };
        proto.removeItem = function (name) {
            if (this === nativeLocal) return localRemoveItem(name);
            if (this === nativeSession) return sessionRemoveItem(name);
            return originalRemove.call(this, name);
        };
        proto.clear = function () {
            if (this === nativeLocal) return localClear();
            if (this === nativeSession) return sessionClear();
            return originalClear.call(this);
        };
        proto.key = function (index) {
            if (this === nativeLocal) return localKey(index);
            if (this === nativeSession) return sessionKey(index);
            return originalKey.call(this, index);
        };
        if (lengthDesc?.configurable && raw.length) {
            Object.defineProperty(proto, "length", {
                configurable: true,
                enumerable: lengthDesc.enumerable,
                get() {
                    if (this === nativeLocal) return localLength();
                    if (this === nativeSession) return sessionLength();
                    return raw.length.call(this);
                },
            });
        }
    }

    function installCookiePatch() {
        const descriptor = Object.getOwnPropertyDescriptor(Document.prototype, "cookie");
        if (!descriptor?.configurable || !descriptor.get || !descriptor.set) return;
        const originalGet = descriptor.get;
        const originalSet = descriptor.set;
        rawCookieGet = originalGet;
        rawCookieSet = originalSet;
        Object.defineProperty(Document.prototype, "cookie", {
            configurable: true,
            enumerable: descriptor.enumerable,
            get() {
                const text = originalGet.call(this);
                if (!text) return text;
                if (locked || !keyBytes) return "";
                return text
                    .split("; ")
                    .map((part) => {
                        const eq = part.indexOf("=");
                        if (eq <= 0) return part;
                        const name = part.slice(0, eq);
                        const value = part.slice(eq + 1);
                        if (!value.startsWith(COOKIE_PREFIX)) return part;
                        try {
                            return `${name}=${decodeCookie(name, value)}`;
                        } catch {
                            return "";
                        }
                    })
                    .filter(Boolean)
                    .join("; ");
            },
            set(value) {
                const text = String(value);
                const parts = text.split(";");
                const first = parts[0] || "";
                const eq = first.indexOf("=");
                if (eq <= 0) {
                    originalSet.call(this, text);
                    return;
                }
                const name = first.slice(0, eq).trim();
                const plain = first.slice(eq + 1);
                const attrs = parts.slice(1);
                const deleting = !plain || /(?:^|;\s*)max-age\s*=\s*0(?:;|$)/i.test(text);
                if (deleting) {
                    originalSet.call(this, text);
                    return;
                }
                if (locked || !keyBytes) return;
                let encoded;
                try {
                    encoded = encodeCookie(name, plain);
                } catch {
                    return;
                }
                originalSet.call(this, [`${name}=${encoded}`, ...attrs].join("; "));
            },
        });
    }

    function onStorageEvent(event) {
        if (event.key === null) {
            location.reload();
            return;
        }
        if (event.key !== META_KEY) return;
        const before = parseMeta(event.oldValue);
        const after = parseMeta(event.newValue);
        if (!after) {
            location.reload();
            return;
        }
        if (after.lock) {
            if (!before?.lock) {
                location.reload();
                return;
            }
            meta = after;
            return;
        }
        if (lockEnabled || !before?.key || Crypto.b64urlEncode(before.key) !== Crypto.b64urlEncode(after.key)) {
            location.reload();
            return;
        }
        meta = after;
    }

    function installCrossTabSync() {
        try {
            window.addEventListener?.("storage", onStorageEvent);
        } catch {
            /* storage 이벤트를 쓸 수 없으면 무시한다 */
        }
    }

    function initStorage() {
        nativeLocal = window.localStorage;
        nativeSession = window.sessionStorage;
        installStoragePatch();
        installCookiePatch();
        installCrossTabSync();
        const stored = parseMeta(rawLocalGet(META_KEY));
        if (stored?.key) {
            meta = stored;
            keyBytes = stored.key;
            lockEnabled = false;
            locked = false;
            migratePlaintextLocal();
            migratePlaintextSession();
        } else if (stored?.lock) {
            meta = stored;
            keyBytes = null;
            lockEnabled = true;
            locked = true;
        } else {
            keyBytes = Crypto.randomBytes(32);
            meta = { v: 1, key: keyBytes };
            saveMeta(meta);
            lockEnabled = false;
            locked = false;
            migratePlaintextLocal();
            migratePlaintextSession();
        }
    }

    function resolveWhenReady() {
        if (readyResolved) return;
        readyResolved = true;
        resolveReady();
    }

    function notifyChange() {
        for (const fn of changeListeners) {
            try {
                fn();
            } catch {
                /* 구독자 오류는 무시한다 */
            }
        }
    }

    function showLockScreen() {
        if (lockScreen || document.getElementById("lockScreen")) return;
        T.i18n?.init?.(null);
        T.i18n?.applyStatic?.();
        document.documentElement.classList.add("app-locked");
        const t = (key, vars) => T.i18n.t(key, vars);
        const pinMode = meta?.lock?.digits === LOCK_PASSWORD_DIGITS;
        const prompt = T.h("p", { class: "lock-prompt", text: t("lockPrompt") });
        const forgot = T.h("button", {
            class: "btn ghost lock-forgot is-hidden",
            type: "button",
            text: t("lockForgot"),
            disabled: true,
            tabindex: "-1",
            "aria-hidden": "true",
        });
        const forgotSlot = T.h("div", { class: "lock-forgot-slot" }, [forgot]);
        let forgotShown = false;
        const showForgot = () => {
            if (forgotShown) return;
            forgotShown = true;
            forgot.classList.remove("is-hidden");
            forgot.disabled = false;
            forgot.tabIndex = 0;
            forgot.setAttribute("aria-hidden", "false");
        };
        let resetDeadline = 0;
        let resetReady = false;
        const tickReset = () => {
            const left = resetDeadline - Date.now();
            if (left <= 0) {
                clearInterval(lockResetTimer);
                lockResetTimer = 0;
                resetDeadline = 0;
                resetReady = true;
                forgot.disabled = false;
                forgot.textContent = t("lockResetRetry");
                return;
            }
            const total = Math.ceil(left / 1000);
            const minutes = Math.floor(total / 60);
            const seconds = String(total % 60).padStart(2, "0");
            forgot.textContent = t("lockResetWait", { time: `${minutes}:${seconds}` });
        };
        forgot.addEventListener("click", async () => {
            if (!resetReady) {
                if (resetDeadline) return;
                resetDeadline = Date.now() + 5 * 60 * 1000;
                forgot.disabled = true;
                tickReset();
                lockResetTimer = setInterval(tickReset, 500);
                return;
            }
            const ok = await (T.confirm
                ? T.confirm({
                      title: t("lockResetConfirmTitle"),
                      text: t("lockResetConfirmText"),
                      confirmLabel: t("lockReset"),
                      danger: true,
                  })
                : Promise.resolve(window.confirm(t("lockResetConfirmText"))));
            if (ok) await resetLocalData();
        });
        let lockCard = null;
        let keyHandler = null;
        let content;
        if (pinMode) {
            let busy = false;
            const pad = T.pinPad({
                length: LOCK_PASSWORD_DIGITS,
                label: t("lockPassword"),
                onComplete: (value) => submitPin(value),
            });
            async function submitPin(password) {
                if (busy) return;
                busy = true;
                pad.setDisabled(true);
                try {
                    await unlock(password);
                } catch {
                    busy = false;
                    pad.setDisabled(false);
                    pad.clear();
                    pad.shake();
                    showForgot();
                }
            }
            keyHandler = (e) => {
                if (e.metaKey || e.ctrlKey || e.altKey) return;
                if (/^\d$/.test(e.key)) {
                    e.preventDefault();
                    pad.press(e.key);
                } else if (e.key === "Backspace") {
                    e.preventDefault();
                    pad.press("delete");
                }
            };
            content = [prompt, pad.dots, pad.keypad, forgotSlot];
        } else {
            let attemptSeq = 0;
            let unlockedLegacy = false;
            let legacyTimer = 0;
            let legacyFinalBusy = false;
            const pad = T.pinPad({
                length: LOCK_PASSWORD_DIGITS,
                label: t("lockPassword"),
                onChange: (value) => handleChange(value),
                onComplete: (value) => handleComplete(value),
            });
            async function attempt(password, { final = false } = {}) {
                if (unlockedLegacy || legacyFinalBusy) return;
                const candidate = String(password || "");
                if (!candidate) return;
                const seq = ++attemptSeq;
                if (final) {
                    legacyFinalBusy = true;
                    pad.setDisabled(true);
                }
                try {
                    await unlock(candidate);
                    unlockedLegacy = true;
                } catch {
                    if (unlockedLegacy || seq !== attemptSeq) return;
                    if (pad.value !== candidate) return;
                    legacyFinalBusy = false;
                    pad.setDisabled(false);
                    pad.clear();
                    pad.shake();
                    showForgot();
                }
            }
            function handleChange(value) {
                clearTimeout(legacyTimer);
                if (unlockedLegacy || legacyFinalBusy) return;
                if (value.length === 4 || value.length === 5) {
                    legacyTimer = setTimeout(() => {
                        if (unlockedLegacy || pad.value !== value) return;
                        void attempt(value);
                    }, 450);
                }
            }
            function handleComplete(value) {
                clearTimeout(legacyTimer);
                void attempt(value, { final: true });
            }
            keyHandler = (e) => {
                if (e.metaKey || e.ctrlKey || e.altKey) return;
                if (/^\d$/.test(e.key)) {
                    e.preventDefault();
                    pad.press(e.key);
                } else if (e.key === "Backspace") {
                    e.preventDefault();
                    pad.press("delete");
                } else if (e.key === "Enter" && pad.value.length >= 4) {
                    e.preventDefault();
                    clearTimeout(legacyTimer);
                    void attempt(pad.value, { final: true });
                }
            };
            content = [prompt, pad.dots, pad.keypad, forgotSlot];
        }
        const bodyContent = T.h("div", { class: "lock-content" }, content);
        lockCard = T.h("div", { class: "lock-card" }, [bodyContent]);
        const box = T.h("div", { class: "lock-wrap" }, [lockCard]);
        lockScreen = T.h(
            "div",
            {
                id: "lockScreen",
                class: "lock-screen",
                role: "dialog",
                "aria-modal": "true",
                "aria-label": t("lockTitle"),
                tabindex: "-1",
            },
            [box],
        );
        lockKeyListener = (e) => {
            if (document.querySelector?.(".nt-modal")) return;
            keyHandler?.(e);
        };
        document.addEventListener?.("keydown", lockKeyListener);
        document.body.append(lockScreen);
    }

    function hideLockScreen() {
        if (lockResetTimer) {
            clearInterval(lockResetTimer);
            lockResetTimer = 0;
        }
        if (lockKeyListener) {
            document.removeEventListener?.("keydown", lockKeyListener);
            lockKeyListener = null;
        }
        lockScreen?.remove();
        lockScreen = null;
        document.documentElement.classList.remove("app-locked");
    }

    function lockErrorText(err) {
        const code = err?.code || "";
        if (code === "lock_wrong_password") return T.i18n.t("lockWrongPassword");
        if (code === "lock_wrong_format") return T.i18n.t("lockWrongFormat");
        if (code === "lock_password_mismatch") return T.i18n.t("lockMismatch");
        return T.i18n.t("lockFailed");
    }

    function validateLockPassword(password) {
        const value = String(password ?? "");
        if (!new RegExp(`^\\d{${LOCK_PASSWORD_DIGITS}}$`).test(value)) throw codedError("lock_wrong_format");
        return value;
    }

    async function wrapKey(password, key, salt, iterations) {
        const derived = await Crypto.deriveKey(password, salt, iterations);
        return Crypto.seal(derived, key, AAD_LOCK);
    }

    async function unwrapKey(lock, password) {
        if (!lock) throw codedError("lock_unavailable");
        try {
            const derived = await Crypto.deriveKey(password, lock.salt, lock.iter);
            const key = Crypto.open(derived, lock.blob, AAD_LOCK);
            if (key.length !== 32) throw codedError("lock_invalid");
            return key;
        } catch (err) {
            if (err?.code) throw err;
            throw codedError("lock_wrong_password");
        }
    }

    async function unlock(password) {
        if (!lockEnabled || !meta?.lock) return false;
        const key = await unwrapKey(meta.lock, password);
        if (meta.lock.digits !== LOCK_PASSWORD_DIGITS && /^\d{6}$/.test(String(password))) {
            meta = { v: 1, lock: { ...meta.lock, digits: LOCK_PASSWORD_DIGITS } };
            saveMeta(meta);
        }
        keyBytes = key;
        locked = false;
        localCache.clear();
        sessionCache.clear();
        writeTicket += 1;
        localWriteTickets.clear();
        migratePlaintextLocal();
        migratePlaintextSession();
        await preloadLocalValues();
        try {
            T.app?.applyStoredTheme?.();
        } catch {
            /* 테마 적용은 앱이 있을 때만 한다 */
        }
        hideLockScreen();
        notifyChange();
        resolveWhenReady();
        return true;
    }

    async function enableLock(password) {
        validateLockPassword(password);
        if (!keyBytes) throw codedError("lock_unavailable");
        const salt = Crypto.randomBytes(16);
        const iter = PBKDF2_ITERATIONS;
        const blob = await wrapKey(password, keyBytes, salt, iter);
        meta = { v: 1, lock: { salt, iter, blob, digits: LOCK_PASSWORD_DIGITS } };
        saveMeta(meta);
        lockEnabled = true;
        locked = false;
        notifyChange();
        return true;
    }

    async function verifyLockPassword(password) {
        if (!lockEnabled || !meta?.lock) return false;
        await unwrapKey(meta.lock, password);
        return true;
    }

    async function disableLock(password) {
        if (!lockEnabled || !meta?.lock) return false;
        const key = await unwrapKey(meta.lock, password);
        keyBytes = key;
        meta = { v: 1, key };
        saveMeta(meta);
        lockEnabled = false;
        locked = false;
        notifyChange();
        return true;
    }

    async function changeLockPassword(currentPassword, nextPassword) {
        validateLockPassword(nextPassword);
        if (!lockEnabled || !meta?.lock) throw codedError("lock_unavailable");
        const key = await unwrapKey(meta.lock, currentPassword);
        const salt = Crypto.randomBytes(16);
        const iter = PBKDF2_ITERATIONS;
        const blob = await wrapKey(nextPassword, key, salt, iter);
        keyBytes = key;
        meta = { v: 1, lock: { salt, iter, blob, digits: LOCK_PASSWORD_DIGITS } };
        saveMeta(meta);
        notifyChange();
        return true;
    }

    function lockNow() {
        if (!lockEnabled) return false;
        keyBytes = null;
        asyncKeyFor = null;
        asyncKeyPromise = null;
        localCache.clear();
        sessionCache.clear();
        writeTicket += 1;
        localWriteTickets.clear();
        locked = true;
        notifyChange();
        location.reload();
        return true;
    }

    async function resetLocalData() {
        keyBytes = null;
        asyncKeyFor = null;
        asyncKeyPromise = null;
        localCache.clear();
        sessionCache.clear();
        writeTicket += 1;
        localWriteTickets.clear();
        try {
            raw?.clear?.call(nativeLocal);
            raw?.clear?.call(nativeSession);
        } catch {
            /* 지울 수 있는 저장소만 정리한다 */
        }
        try {
            navigator.serviceWorker?.controller?.postMessage({ type: "clear-cache" });
            navigator.serviceWorker
                ?.getRegistration?.()
                .then((reg) => reg?.active?.postMessage({ type: "clear-cache" }))
                .catch(() => {
                    /* 서비스 워커 등록 조회는 최선 시도다 */
                });
        } catch {
            /* 서비스 워커가 없으면 건너뛴다 */
        }
        try {
            T.turnPages?.close?.();
        } catch {
            /* 페이지 캐시 연결이 없으면 넘어간다 */
        }
        try {
            const dbs = (await indexedDB.databases?.()) || [];
            for (const db of dbs) {
                if (!db?.name) continue;
                await new Promise((resolve) => {
                    let settled = false;
                    let timer = 0;
                    const done = () => {
                        if (settled) return;
                        settled = true;
                        clearTimeout(timer);
                        resolve();
                    };
                    try {
                        const req = indexedDB.deleteDatabase(db.name);
                        req.onsuccess = done;
                        req.onerror = done;
                        req.onblocked = done;
                        timer = setTimeout(done, 500);
                    } catch {
                        done();
                    }
                });
            }
        } catch {
            /* IndexedDB를 쓸 수 없으면 건너뛴다 */
        }
        try {
            if (rawCookieGet && rawCookieSet) {
                const text = rawCookieGet.call(document);
                for (const part of text.split("; ")) {
                    const name = part.split("=")[0]?.trim();
                    if (name) rawCookieSet.call(document, `${name}=; Max-Age=0; path=/`);
                }
            }
        } catch {
            /* 쿠키를 지울 수 없으면 건너뛴다 */
        }
        try {
            if (window.caches?.keys) {
                const keys = await caches.keys();
                await Promise.all(keys.map((key) => caches.delete(key)));
            }
        } catch {
            /* Cache Storage를 쓸 수 없으면 건너뛴다 */
        }
        hideLockScreen();
        location.reload();
    }

    function encryptText(text, domain = "data") {
        if (!keyBytes) throw codedError("lock_locked");
        const sealed = Crypto.seal(keyBytes, Crypto.utf8Encode(String(text)), aad(AAD_ID, domain));
        return Crypto.b64urlEncode(sealed);
    }

    function decryptText(token, domain = "data") {
        if (!keyBytes) throw codedError("lock_locked");
        const sealed = Crypto.b64urlDecode(String(token));
        return Crypto.utf8Decode(Crypto.open(keyBytes, sealed, aad(AAD_ID, domain)));
    }

    function keyedId(text) {
        if (!keyBytes) throw codedError("lock_locked");
        return Crypto.b64urlEncode(Crypto.sha256(Crypto.concat(keyBytes, AAD_ID, Crypto.utf8Encode(String(text)))));
    }

    async function encryptTextAsync(text, domain = "data") {
        if (!keyBytes) throw codedError("lock_locked");
        const key = await asyncStorageKey();
        if (!key) return encryptText(text, domain);
        const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
        const cipher = await globalThis.crypto.subtle.encrypt(
            { name: "AES-GCM", iv, additionalData: asyncAad("text", domain) },
            key,
            Crypto.utf8Encode(String(text)),
        );
        return `a1:${Crypto.b64urlEncode(Crypto.concat(iv, new Uint8Array(cipher)))}`;
    }

    async function decryptTextAsync(token, domain = "data") {
        if (!keyBytes) throw codedError("lock_locked");
        const value = String(token);
        if (!value.startsWith("a1:")) return decryptText(value, domain);
        const key = await asyncStorageKey();
        if (!key) throw codedError("lock_locked");
        const bytes = Crypto.b64urlDecode(value.slice(3));
        if (bytes.length < 12 + 16) throw codedError("lock_locked");
        const plain = await globalThis.crypto.subtle.decrypt(
            { name: "AES-GCM", iv: bytes.subarray(0, 12), additionalData: asyncAad("text", domain) },
            key,
            bytes.subarray(12),
        );
        return Crypto.utf8Decode(new Uint8Array(plain));
    }

    const safeApi = {
        whenReady: () => ready,
        isLockEnabled: () => lockEnabled,
        isLocked: () => locked,
        hasKey: () => Boolean(keyBytes),
        onChange(fn) {
            changeListeners.add(fn);
            return () => changeListeners.delete(fn);
        },
        isPinLock: () => lockEnabled && meta?.lock?.digits === LOCK_PASSWORD_DIGITS,
        enableLock,
        verifyLockPassword,
        disableLock,
        changeLockPassword,
        lockNow,
        unlock,
        resetLocalData,
        setItemAsync,
        encryptText,
        decryptText,
        encryptTextAsync,
        decryptTextAsync,
        keyedId,
        lockErrorText,
    };

    try {
        initStorage();
        if (locked) {
            showLockScreen();
        } else {
            preloadLocalValues()
                .catch(() => undefined)
                .then(() => resolveWhenReady());
        }
    } catch {
        lockEnabled = false;
        locked = false;
        resolveWhenReady();
    }

    T.secureStorage = safeApi;
})(window.Taby);
