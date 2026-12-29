/* tabyBot 웹 클라이언트: 이전 대화 구간을 IndexedDB에 보관한다. */
((T) => {
    "use strict";

    const DB_NAME = "tabybot.turn-pages.v2";
    const LEGACY_DB_NAME = "tabybot.turn-pages";
    const STORE = "pages";
    const VERSION = 1;
    const SEP = "\u0001";
    const DOMAIN = "turn-pages";
    let opening = null;
    let connection = null;
    let legacyRemoved = false;

    function secure() {
        return T.secureStorage;
    }

    function removeLegacyDb() {
        if (legacyRemoved) return;
        legacyRemoved = true;
        try {
            indexedDB.deleteDatabase(LEGACY_DB_NAME);
        } catch {
            /* 레거시 캐시가 없으면 넘어간다 */
        }
    }

    function openDb() {
        if (opening) return opening;
        removeLegacyDb();
        opening = new Promise((resolve) => {
            if (typeof indexedDB === "undefined") {
                resolve(null);
                return;
            }
            let req;
            try {
                req = indexedDB.open(DB_NAME, VERSION);
            } catch {
                resolve(null);
                return;
            }
            req.onupgradeneeded = () => {
                const db = req.result;
                if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: "key" });
            };
            req.onsuccess = () => {
                connection = req.result;
                resolve(req.result);
            };
            req.onerror = () => resolve(null);
            req.onblocked = () => resolve(null);
        });
        return opening;
    }

    function pageKey(convId, gen, before) {
        return `${convId}${SEP}${gen}${SEP}${before}`;
    }

    function recordKey(convId, gen, before) {
        return secure().keyedId(pageKey(convId, gen, before));
    }

    function recordOwner(convId) {
        return secure().keyedId(`owner:${convId}`);
    }

    function recordGen(convId, gen) {
        return secure().keyedId(`gen:${convId}:${gen}`);
    }

    function encodeRecord(convId, gen, before, turns, hasOlder, savedAt) {
        const text = JSON.stringify({ convId, gen, before, turns, hasOlder: hasOlder === true, savedAt });
        if (secure().encryptTextAsync) return secure().encryptTextAsync(text, DOMAIN);
        return Promise.resolve(secure().encryptText(text, DOMAIN));
    }

    async function decodeRecord(blob) {
        const text = secure().decryptTextAsync ? await secure().decryptTextAsync(blob, DOMAIN) : secure().decryptText(blob, DOMAIN);
        return JSON.parse(text);
    }

    async function put(convId, gen, page) {
        const db = await openDb();
        if (!db || !secure()?.hasKey()) return false;
        const before = page.before;
        let blob;
        try {
            blob = await encodeRecord(convId, gen, before, page.turns, page.hasOlder, Date.now());
        } catch {
            return false;
        }
        return new Promise((resolve) => {
            const tx = db.transaction(STORE, "readwrite");
            tx.objectStore(STORE).put({
                key: recordKey(convId, gen, before),
                owner: recordOwner(convId),
                gen: recordGen(convId, gen),
                blob,
            });
            tx.oncomplete = () => resolve(true);
            tx.onerror = () => resolve(false);
            tx.onabort = () => resolve(false);
        });
    }

    async function get(convId, gen, before) {
        const db = await openDb();
        if (!db || !secure()?.hasKey()) return null;
        const key = recordKey(convId, gen, before);
        return new Promise((resolve) => {
            const tx = db.transaction(STORE, "readonly");
            const req = tx.objectStore(STORE).get(key);
            req.onsuccess = () => {
                const value = req.result;
                if (!value?.blob) {
                    resolve(null);
                    return;
                }
                decodeRecord(value.blob)
                    .then((data) => {
                        resolve({
                            before: data.before,
                            turns: Array.isArray(data.turns) ? data.turns : [],
                            hasOlder: data.hasOlder === true,
                        });
                    })
                    .catch(() => resolve(null));
            };
            req.onerror = () => resolve(null);
        });
    }

    async function cleanup(convId, gen) {
        const db = await openDb();
        if (!db || !secure()?.hasKey()) return;
        const ownerTag = recordOwner(convId);
        const genTag = recordGen(convId, gen);
        return new Promise((resolve) => {
            const tx = db.transaction(STORE, "readwrite");
            const store = tx.objectStore(STORE);
            const req = store.openCursor();
            req.onsuccess = () => {
                const cursor = req.result;
                if (!cursor) return;
                const value = cursor.value;
                if (value?.owner === ownerTag) {
                    if (value.gen !== genTag) cursor.delete();
                } else if (!value?.owner) {
                    cursor.delete();
                }
                cursor.continue();
            };
            tx.oncomplete = () => resolve(true);
            tx.onerror = () => resolve(false);
            tx.onabort = () => resolve(false);
        });
    }

    async function clearAll() {
        const db = await openDb();
        if (!db) return;
        return new Promise((resolve) => {
            const tx = db.transaction(STORE, "readwrite");
            tx.objectStore(STORE).clear();
            tx.oncomplete = () => resolve(true);
            tx.onerror = () => resolve(false);
            tx.onabort = () => resolve(false);
        });
    }

    async function count() {
        const db = await openDb();
        if (!db) return 0;
        return new Promise((resolve) => {
            const tx = db.transaction(STORE, "readonly");
            const req = tx.objectStore(STORE).count();
            req.onsuccess = () => resolve(Number(req.result || 0));
            req.onerror = () => resolve(0);
            req.onabort = () => resolve(0);
        });
    }

    function close() {
        try {
            connection?.close();
        } catch {
            /* 이미 닫힌 연결은 무시한다 */
        }
        connection = null;
        opening = null;
    }

    T.turnPages = { put, get, cleanup, clearAll, count, close, key: pageKey };
})(window.Taby);
