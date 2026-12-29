import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const CRYPTO_SOURCE = fs.readFileSync(path.join(ROOT, "codes/public/assets/js/secure-crypto.js"), "utf8");
const STORAGE_SOURCE = fs.readFileSync(path.join(ROOT, "codes/public/assets/js/secure-storage.js"), "utf8");
const META_KEY = "tabybot.secure.meta";
const noop = () => undefined;

function makeElement() {
    const listeners = new Map();
    const el = {
        hidden: false,
        disabled: false,
        value: "",
        textContent: "",
        children: [],
        classList: { add: noop, remove: noop, toggle: noop },
        append(...kids) {
            el.children.push(...kids);
        },
        remove: noop,
        focus: noop,
        select: noop,
        setAttribute: noop,
        addEventListener(type, fn) {
            if (!listeners.has(type)) listeners.set(type, []);
            listeners.get(type).push(fn);
        },
        getBoundingClientRect: () => ({ width: 100, height: 20 }),
    };
    return el;
}

function makeClasses() {
    class FakeStorage {
        constructor(data) {
            this.data = data;
        }
        getItem(key) {
            const k = String(key);
            return this.data.has(k) ? this.data.get(k) : null;
        }
        setItem(key, value) {
            this.data.set(String(key), String(value));
        }
        removeItem(key) {
            this.data.delete(String(key));
        }
        clear() {
            this.data.clear();
        }
        key(index) {
            return [...this.data.keys()][Number(index)] ?? null;
        }
        get length() {
            return this.data.size;
        }
    }

    class FakeDocument {
        constructor(jar) {
            this.jar = jar;
        }
        get cookie() {
            return [...this.jar.entries()].map(([name, value]) => `${name}=${value}`).join("; ");
        }
        set cookie(text) {
            const parts = String(text).split(";");
            const first = parts[0] || "";
            const eq = first.indexOf("=");
            if (eq <= 0) return;
            const name = first.slice(0, eq).trim();
            const value = first.slice(eq + 1);
            const expired = parts.slice(1).some((part) => /^\s*max-age\s*=\s*0\s*$/i.test(part));
            if (!value || expired) this.jar.delete(name);
            else this.jar.set(name, value);
        }
    }

    return { FakeStorage, FakeDocument };
}

function makeBacking() {
    return {
        local: new Map(),
        session: new Map(),
        cookies: new Map(),
        deletedDbs: [],
        reloads: 0,
    };
}

function makeEnv(backing) {
    const { FakeStorage, FakeDocument } = makeClasses();
    const local = new FakeStorage(backing.local);
    const session = new FakeStorage(backing.session);
    const document = new FakeDocument(backing.cookies);
    const T = {
        i18n: {
            t: (key) => key,
            init: noop,
            applyStatic: noop,
        },
        h: () => makeElement(),
        icon: () => makeElement(),
        pinPad: () => ({
            dots: makeElement(),
            keypad: makeElement(),
            value: "",
            press: noop,
            clear: noop,
            shake: noop,
            setDisabled: noop,
        }),
        confirm: async () => true,
    };
    const documentElement = { classList: { add: noop, remove: noop } };
    const windowListeners = new Map();
    const sandbox = {
        crypto: globalThis.crypto,
        TextEncoder,
        TextDecoder,
        btoa,
        atob,
        setTimeout,
        clearTimeout,
        console,
        navigator: {},
        location: {
            reload() {
                backing.reloads += 1;
            },
        },
        Document: FakeDocument,
        document: Object.assign(document, {
            documentElement,
            body: { append: noop },
            getElementById: () => null,
        }),
        indexedDB: {
            databases: async () => [{ name: "tabybot.turn-pages.v2" }],
            deleteDatabase(name) {
                backing.deletedDbs.push(name);
                const req = {};
                queueMicrotask(() => req.onsuccess?.());
                return req;
            },
        },
        caches: {
            keys: async () => [],
            delete: async () => true,
        },
        window: {
            Taby: T,
            localStorage: local,
            sessionStorage: session,
            caches: { keys: async () => [], delete: async () => true },
            addEventListener(type, fn) {
                if (!windowListeners.has(type)) windowListeners.set(type, []);
                windowListeners.get(type).push(fn);
            },
        },
        localStorage: local,
        sessionStorage: session,
    };
    vm.createContext(sandbox);
    vm.runInContext(CRYPTO_SOURCE, sandbox);
    vm.runInContext(STORAGE_SOURCE, sandbox);
    return { api: T.secureStorage, T, sandbox, localStorage: local, sessionStorage: session, document: sandbox.document, windowListeners };
}

async function settle(promise) {
    try {
        return { ok: true, value: await promise };
    } catch (error) {
        return { ok: false, error };
    }
}

test("초기화: 메타 키를 만들고 기존 평문을 모두 암호화해 읽기는 그대로 둔다", async () => {
    const backing = makeBacking();
    backing.local.set("tabybot.theme", "light");
    backing.session.set("draft", "초안");

    const { api, localStorage, sessionStorage, document } = makeEnv(backing);
    assert.equal(api.isLockEnabled(), false);
    assert.equal(api.isLocked(), false);
    assert.equal(api.hasKey(), true);
    await api.whenReady();
    assert.equal(await api.whenReady(), undefined);

    const meta = JSON.parse(backing.local.get(META_KEY));
    assert.equal(meta.v, 1);
    assert.equal(Buffer.from(meta.key, "base64url").length, 32);
    assert.equal(backing.local.get(META_KEY).includes(api.encryptText("x")), false);

    document.cookie = "pref=plain-cookie; path=/";
    assert.equal(localStorage.getItem("tabybot.theme"), "light");
    assert.equal(sessionStorage.getItem("draft"), "초안");
    assert.equal(document.cookie, "pref=plain-cookie");
    assert.match(backing.local.get("tabybot.theme"), /^enc1:/);
    assert.match(backing.session.get("draft"), /^enc1:/);
    assert.match(backing.cookies.get("pref"), /^c1\./);
    assert.equal(backing.local.get("tabybot.theme").includes("light"), false);
    assert.equal(backing.cookies.get("pref").includes("plain-cookie"), false);
    assert.equal(localStorage.getItem(META_KEY), null);
});

test("투명한 저장소: 쓰기와 읽기, 삭제, 목록이 원래 의미대로 동작한다", async () => {
    const backing = makeBacking();
    const { api, localStorage, sessionStorage, document } = makeEnv(backing);
    await api.whenReady();

    localStorage.setItem("a", "first");
    localStorage.setItem("a", "second");
    localStorage.setItem("b", "값");
    sessionStorage.setItem("s", "session-value");
    document.cookie = "c=one; path=/";
    document.cookie = "d=two; path=/";

    assert.equal(localStorage.getItem("a"), "second");
    assert.equal(localStorage.length, 2);
    assert.deepEqual([localStorage.key(0), localStorage.key(1)].sort(), ["a", "b"]);
    assert.equal(localStorage.key(99), null);
    assert.equal(sessionStorage.getItem("s"), "session-value");
    assert.equal(sessionStorage.length, 1);
    assert.equal(document.cookie, "c=one; d=two");

    localStorage.removeItem("a");
    assert.equal(localStorage.getItem("a"), null);
    document.cookie = "c=; max-age=0; path=/";
    assert.equal(document.cookie, "d=two");

    localStorage.clear();
    sessionStorage.clear();
    assert.equal(localStorage.length, 0);
    assert.equal(sessionStorage.length, 0);
    assert.equal(JSON.parse(backing.local.get(META_KEY)).v, 1);
});

test("같은 값도 매번 다른 암호문이 되고 도메인마다 복호화 결과가 분리된다", async () => {
    const backing = makeBacking();
    const { api, localStorage } = makeEnv(backing);
    await api.whenReady();

    localStorage.setItem("x", "same");
    const first = backing.local.get("x");
    localStorage.setItem("x", "same");
    const second = backing.local.get("x");
    assert.notEqual(first, second);

    const a = api.encryptText("secret", "domain-a");
    const b = api.encryptText("secret", "domain-b");
    assert.notEqual(a, b);
    assert.equal(api.decryptText(a, "domain-a"), "secret");
    assert.equal(api.decryptText(b, "domain-b"), "secret");
    assert.throws(() => api.decryptText(a, "domain-b"));
    assert.equal(api.keyedId("item"), api.keyedId("item"));
    assert.notEqual(api.keyedId("item"), api.keyedId("other"));
});

test("불변 조건: 잠금 비밀번호는 6자리 숫자여야 한다", async () => {
    const backing = makeBacking();
    const { api } = makeEnv(backing);
    for (const bad of ["", "12345", "1234567", "abcdef", "12 456"]) {
        const result = await settle(api.enableLock(bad));
        assert.equal(result.ok, false, bad);
        assert.equal(result.error.code, "lock_wrong_format", bad);
    }
    assert.equal(api.isLockEnabled(), false);
});

test("잠금: 키는 비밀번호로 감싸 저장되고 잠긴 상태에서는 데이터를 읽을 수 없다", async () => {
    const backing = makeBacking();
    const first = makeEnv(backing);
    await first.api.whenReady();
    first.localStorage.setItem("keep", "value");
    first.document.cookie = "ck=val; path=/";
    await first.api.enableLock("123456");

    const lockedMeta = JSON.parse(backing.local.get(META_KEY));
    assert.equal(lockedMeta.key, undefined);
    assert.equal(Buffer.from(lockedMeta.lock.salt, "base64url").length, 16);
    assert.equal(lockedMeta.lock.iter, 250000);
    assert.equal(lockedMeta.lock.digits, 6);
    assert.ok(lockedMeta.lock.blob.length > 32);

    const second = makeEnv(backing);
    assert.equal(second.api.isLockEnabled(), true);
    assert.equal(second.api.isLocked(), true);
    assert.equal(second.api.hasKey(), false);
    assert.equal(second.localStorage.getItem("keep"), null);
    assert.equal(second.sessionStorage.length, 0);
    assert.equal(second.document.cookie, "");
    const readyEarly = await Promise.race([second.api.whenReady().then(() => true), new Promise((resolve) => setTimeout(() => resolve(false), 15))]);
    assert.equal(readyEarly, false);

    const wrong = await settle(second.api.unlock("wrong"));
    assert.equal(wrong.ok, false);
    assert.equal(wrong.error.code, "lock_wrong_password");
    assert.equal(second.api.isLocked(), true);

    assert.equal(await second.api.unlock("123456"), true);
    assert.equal(second.api.isLocked(), false);
    assert.equal(second.api.hasKey(), true);
    assert.equal(second.localStorage.getItem("keep"), "value");
    assert.equal(second.document.cookie, "ck=val");
    await second.api.whenReady();
});

test("불변 조건: 잠금 확인은 현재 암호만 통과시키고 잠금 상태를 바꾸지 않는다", async () => {
    const backing = makeBacking();
    const env = makeEnv(backing);
    await env.api.whenReady();
    await env.api.enableLock("123456");
    assert.equal(env.api.isPinLock(), true);
    assert.equal(await env.api.verifyLockPassword("123456"), true);
    await assert.rejects(env.api.verifyLockPassword("654321"), (err) => err.code === "lock_wrong_password");
    assert.equal(env.api.isLocked(), false);
});

test("잠금 비밀번호 변경과 해제는 현재 비밀번호를 확인한다", async () => {
    const backing = makeBacking();
    const first = makeEnv(backing);
    await first.api.whenReady();
    first.localStorage.setItem("data", "preserved");
    await first.api.enableLock("123456");

    await assert.rejects(first.api.changeLockPassword("wrong", "654321"), (err) => err.code === "lock_wrong_password");
    await assert.rejects(first.api.changeLockPassword("123456", "12345"), (err) => err.code === "lock_wrong_format");
    await first.api.changeLockPassword("123456", "654321");

    const second = makeEnv(backing);
    await assert.rejects(second.api.unlock("123456"), (err) => err.code === "lock_wrong_password");
    await second.api.unlock("654321");
    assert.equal(second.localStorage.getItem("data"), "preserved");

    await assert.rejects(second.api.disableLock("bad"), (err) => err.code === "lock_wrong_password");
    await second.api.disableLock("654321");
    const plainMeta = JSON.parse(backing.local.get(META_KEY));
    assert.equal(plainMeta.key.length > 0, true);
    assert.equal(plainMeta.lock, undefined);

    const third = makeEnv(backing);
    assert.equal(third.api.isLocked(), false);
    assert.equal(third.localStorage.getItem("data"), "preserved");
});

test("지금 잠그기: 메모리의 키를 지우고 잠금 상태로 다시 읽게 한다", async () => {
    const backing = makeBacking();
    const { api, localStorage } = makeEnv(backing);
    await api.whenReady();
    localStorage.setItem("x", "y");
    await api.enableLock("123456");
    assert.equal(api.lockNow(), true);
    assert.equal(backing.reloads, 1);
    assert.equal(api.isLocked(), true);
    assert.equal(api.hasKey(), false);
    assert.equal(localStorage.getItem("x"), null);

    const fresh = makeEnv(backing);
    await fresh.api.unlock("123456");
    assert.equal(fresh.localStorage.getItem("x"), "y");
});

test("비동기 저장: 큰 값을 AES-GCM으로 저장하고 다음 로드에서 준비 완료 전에 복원한다", async () => {
    const backing = makeBacking();
    const env = makeEnv(backing);
    await env.api.whenReady();
    const value = "가".repeat(2000);
    assert.equal(await env.api.setItemAsync("tabybot.snapshot.v1", value), true);
    assert.match(backing.local.get("tabybot.snapshot.v1"), /^enc2:/);
    assert.equal(env.localStorage.getItem("tabybot.snapshot.v1"), value);

    const second = makeEnv(backing);
    await second.api.whenReady();
    assert.equal(second.localStorage.getItem("tabybot.snapshot.v1"), value);
});

test("비동기 저장: 잠금 해제 때 복원하고 늦게 끝난 비동기 쓰기가 최신 값을 덮지 않는다", async () => {
    const backing = makeBacking();
    const env = makeEnv(backing);
    await env.api.whenReady();
    const pending = env.api.setItemAsync("key", "old");
    env.localStorage.setItem("key", "new");
    assert.equal(await pending, false);
    assert.equal(env.localStorage.getItem("key"), "new");
    assert.match(backing.local.get("key"), /^enc1:/);

    await env.api.setItemAsync("big", "locked-value");
    await env.api.enableLock("123456");
    const locked = makeEnv(backing);
    await locked.api.unlock("123456");
    assert.equal(locked.localStorage.getItem("big"), "locked-value");
});

test("비동기 텍스트 암호화: 도메인을 분리하고 변조를 거절한다", async () => {
    const backing = makeBacking();
    const env = makeEnv(backing);
    await env.api.whenReady();
    const token = await env.api.encryptTextAsync("secret", "domain-a");
    assert.match(token, /^a1:/);
    assert.notEqual(token, await env.api.encryptTextAsync("secret", "domain-a"));
    assert.equal(await env.api.decryptTextAsync(token, "domain-a"), "secret");
    await assert.rejects(env.api.decryptTextAsync(token, "domain-b"));
    const tampered = token.slice(0, -2) + (token.endsWith("AA") ? "BB" : "AA");
    await assert.rejects(env.api.decryptTextAsync(tampered, "domain-a"));
    assert.equal(env.api.encryptText("sync", "domain-a").startsWith("a1:"), false);
});

test("다른 탭에서 잠금을 걸거나 저장소를 지우면 다시 읽는다", async () => {
    const backing = makeBacking();
    const { api, windowListeners } = makeEnv(backing);
    await api.whenReady();
    const onStorage = windowListeners.get("storage")[0];
    assert.ok(onStorage);

    const plainMeta = backing.local.get(META_KEY);
    const lockedMeta = JSON.stringify({
        v: 1,
        lock: { salt: "c2FsdA", iter: 1, blob: "AAAA" },
    });
    onStorage({ key: META_KEY, oldValue: plainMeta, newValue: lockedMeta });
    assert.equal(backing.reloads, 1);

    backing.reloads = 0;
    onStorage({ key: META_KEY, oldValue: lockedMeta, newValue: lockedMeta });
    assert.equal(backing.reloads, 0);

    onStorage({ key: null, oldValue: null, newValue: null });
    assert.equal(backing.reloads, 1);
});

test("로컬 데이터 초기화: 서비스 워커가 준비되지 않아도 멈추지 않는다", async () => {
    const backing = makeBacking();
    const env = makeEnv(backing);
    await env.api.whenReady();
    env.sandbox.navigator.serviceWorker = {
        ready: new Promise(() => {
            /* 영원히 준비되지 않는 서비스 워커 */
        }),
        getRegistration: async () => null,
    };
    await env.api.resetLocalData();
    assert.equal(backing.reloads, 1);
});

test("로컬 데이터 초기화: 저장소, 쿠키, IndexedDB를 지우고 새 키로 시작한다", async () => {
    const backing = makeBacking();
    const { api, localStorage, sessionStorage, document } = makeEnv(backing);
    await api.whenReady();
    const oldKey = api.encryptText("x");
    localStorage.setItem("x", "y");
    sessionStorage.setItem("s", "t");
    document.cookie = "c=v; path=/";
    await api.enableLock("123456");
    await api.lockNow();
    backing.reloads = 0;
    await api.resetLocalData();
    assert.equal(backing.reloads, 1);
    assert.equal(backing.local.size, 0);
    assert.equal(backing.session.size, 0);
    assert.equal(backing.cookies.size, 0);
    assert.deepEqual(backing.deletedDbs, ["tabybot.turn-pages.v2"]);
    assert.equal(api.hasKey(), false);
    assert.equal(localStorage.getItem("x"), null);

    const fresh = makeEnv(backing);
    assert.equal(fresh.api.isLocked(), false);
    assert.equal(fresh.localStorage.getItem("x"), null);
    assert.notEqual(fresh.api.encryptText("x"), oldKey);
});
