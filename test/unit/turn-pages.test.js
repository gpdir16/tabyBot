import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const SOURCE = fs.readFileSync(path.join(ROOT, "codes/public/assets/js/state/turn-pages.js"), "utf8");
const DB_NAME = "tabybot.turn-pages.v2";
const plain = (value) => JSON.parse(JSON.stringify(value));
const noop = () => undefined;

function makeFakeIndexedDb() {
    const databases = new Map();
    const deleted = [];
    const state = { hasKey: true };

    function openDb(name) {
        if (!databases.has(name)) {
            const store = { map: new Map() };
            databases.set(name, { name, version: 1, store });
        }
        return databases.get(name);
    }

    function request(run) {
        const req = { result: undefined, onsuccess: null, onerror: null, onupgradeneeded: null, onblocked: null };
        queueMicrotask(() => {
            run(req);
        });
        return req;
    }

    function makeTransaction(db) {
        const tx = {
            oncomplete: null,
            onerror: null,
            onabort: null,
            pending: 0,
            done: false,
            finish() {
                if (this.done || this.pending > 0) return;
                this.done = true;
                queueMicrotask(() => {
                    this.oncomplete?.();
                });
            },
            objectStore(name) {
                assert.equal(name, "pages");
                if (!db.store) throw new Error("no store");
                const map = db.store.map;
                const start = () => {
                    tx.pending += 1;
                };
                const end = () => {
                    tx.pending -= 1;
                    queueMicrotask(() => tx.finish());
                };
                return {
                    put(value) {
                        start();
                        const req = {};
                        queueMicrotask(() => {
                            map.set(value.key, structuredClone(value));
                            end();
                        });
                        return req;
                    },
                    get(key) {
                        start();
                        return request((req) => {
                            req.result = map.has(key) ? structuredClone(map.get(key)) : undefined;
                            req.onsuccess?.();
                            end();
                        });
                    },
                    getAll() {
                        start();
                        return request((req) => {
                            req.result = [...map.values()].map((value) => structuredClone(value));
                            req.onsuccess?.();
                            end();
                        });
                    },
                    clear() {
                        start();
                        queueMicrotask(() => {
                            map.clear();
                            end();
                        });
                        return {};
                    },
                    count() {
                        start();
                        return request((req) => {
                            req.result = map.size;
                            req.onsuccess?.();
                            end();
                        });
                    },
                    openCursor() {
                        start();
                        const entries = [...map.entries()].map(([key, value]) => [key, structuredClone(value)]);
                        let index = 0;
                        const req = { result: null, onsuccess: null };
                        const next = () => {
                            if (index >= entries.length) {
                                req.result = null;
                                req.onsuccess?.();
                                end();
                                return;
                            }
                            const [key, value] = entries[index];
                            req.result = {
                                value,
                                delete() {
                                    map.delete(key);
                                },
                                continue() {
                                    index += 1;
                                    next();
                                },
                            };
                            req.onsuccess?.();
                        };
                        queueMicrotask(next);
                        return req;
                    },
                };
            },
        };
        queueMicrotask(() => tx.finish());
        return tx;
    }

    const indexedDB = {
        open(name) {
            const req = { result: null, onupgradeneeded: null, onsuccess: null, onerror: null, onblocked: null };
            queueMicrotask(() => {
                const db = openDb(name);
                const fakeDb = {
                    objectStoreNames: { contains: (storeName) => storeName === "pages" && Boolean(db.store) },
                    createObjectStore(storeName) {
                        assert.equal(storeName, "pages");
                        db.store ??= { map: new Map() };
                        return {};
                    },
                    transaction(storeName) {
                        assert.equal(storeName, "pages");
                        return makeTransaction(db);
                    },
                    close: noop,
                };
                req.result = fakeDb;
                req.onupgradeneeded?.();
                req.onsuccess?.();
            });
            return req;
        },
        deleteDatabase(name) {
            deleted.push(name);
            return {};
        },
    };

    return {
        indexedDB,
        deleted,
        state,
        records() {
            const db = databases.get(DB_NAME);
            return db?.store ? [...db.store.map.values()] : [];
        },
    };
}

function makeEnv() {
    const idb = makeFakeIndexedDb();
    const T = { secureStorage: null };
    T.secureStorage = {
        hasKey: () => idb.state.hasKey,
        encryptText: (text) => Buffer.from(String(text), "utf8").toString("base64"),
        decryptText: (token) => Buffer.from(String(token), "base64").toString("utf8"),
        encryptTextAsync: async (text) => Buffer.from(String(text), "utf8").toString("base64"),
        decryptTextAsync: async (token) => Buffer.from(String(token), "base64").toString("utf8"),
        keyedId: (text) => `id:${Buffer.from(String(text), "utf8").toString("base64url")}`,
    };
    const sandbox = { window: { Taby: T }, indexedDB: idb.indexedDB };
    vm.createContext(sandbox);
    vm.runInContext(SOURCE, sandbox);
    return { api: T.turnPages, idb, T };
}

test("페이지 캐시: 암호문으로 저장하고 같은 내용을 복원한다", async () => {
    const { api, idb } = makeEnv();
    const page = { before: 120, turns: [{ role: "user", text: "비밀 대화" }], hasOlder: true };
    assert.equal(await api.put("conv-a", "gen-1", page), true);
    assert.deepEqual(idb.deleted, ["tabybot.turn-pages"]);
    const [raw] = idb.records();
    assert.equal(raw.blob.includes("비밀 대화"), false);
    assert.equal(raw.key.includes("conv-a"), false);
    assert.deepEqual(plain(await api.get("conv-a", "gen-1", 120)), page);
    assert.equal(await api.count(), 1);
    assert.equal(await api.put("conv-a", "gen-1", { before: 120, turns: [] }), true);
    assert.equal((await api.get("conv-a", "gen-1", 120)).hasOlder, false);
});

test("페이지 캐시: 세대가 바뀐 페이지만 정리하고 깨진 레코드도 지운다", async () => {
    const { api, idb } = makeEnv();
    await api.put("conv-a", "gen-1", { before: 10, turns: [{ text: "old" }] });
    await api.put("conv-a", "gen-2", { before: 20, turns: [{ text: "new" }] });
    await api.put("conv-b", "gen-1", { before: 10, turns: [{ text: "other" }] });
    idb.records().push({ key: "corrupt", blob: "%%%" });
    await api.put("conv-a", "gen-1", { before: 10, turns: [{ text: "old" }] });
    await api.cleanup("conv-a", "gen-2");
    assert.equal(await api.get("conv-a", "gen-1", 10), null);
    assert.deepEqual(plain(await api.get("conv-a", "gen-2", 20)), { before: 20, turns: [{ text: "new" }], hasOlder: false });
    assert.deepEqual(plain(await api.get("conv-b", "gen-1", 10)), { before: 10, turns: [{ text: "other" }], hasOlder: false });
    assert.equal(await api.count(), 2);
});

test("페이지 캐시: 잠긴 상태에서는 읽고 쓰지 않으며 전체 삭제와 조회가 안전하다", async () => {
    const { api, idb } = makeEnv();
    await api.put("conv-a", "gen-1", { before: 10, turns: [{ text: "saved" }] });
    idb.state.hasKey = false;
    assert.equal(await api.put("conv-b", "gen-1", { before: 1, turns: [] }), false);
    assert.equal(await api.get("conv-a", "gen-1", 10), null);
    await api.cleanup("conv-a", "gen-2");
    assert.equal(await api.count(), 1);
    idb.state.hasKey = true;
    await api.clearAll();
    assert.equal(await api.count(), 0);
});
