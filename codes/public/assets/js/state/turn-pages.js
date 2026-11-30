/* tabyBot 웹 클라이언트: 이전 대화 구간을 IndexedDB에 보관한다.
   백그라운드에서 오래된 구간을 계속 받아 두고, 위로 올릴 때 네트워크를 기다리지 않는다.
   메모리에는 가까운 몇 구간만 두고 전체는 여기에 쌓아 아이폰 메모리를 지킨다. */
((T) => {
    "use strict";

    const DB_NAME = "tabybot.turn-pages";
    const STORE = "pages";
    const VERSION = 1;
    const SEP = "\u0001";
    let opening = null;

    function openDb() {
        if (opening) return opening;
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
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => resolve(null);
            req.onblocked = () => resolve(null);
        });
        return opening;
    }

    function pageKey(convId, gen, before) {
        return `${convId}${SEP}${gen}${SEP}${before}`;
    }

    async function put(convId, gen, page) {
        const db = await openDb();
        if (!db) return false;
        return new Promise((resolve) => {
            const tx = db.transaction(STORE, "readwrite");
            tx.objectStore(STORE).put({
                key: pageKey(convId, gen, page.before),
                convId,
                gen,
                before: page.before,
                turns: page.turns,
                hasOlder: page.hasOlder === true,
                savedAt: Date.now(),
            });
            tx.oncomplete = () => resolve(true);
            tx.onerror = () => resolve(false);
            tx.onabort = () => resolve(false);
        });
    }

    async function get(convId, gen, before) {
        const db = await openDb();
        if (!db) return null;
        return new Promise((resolve) => {
            const tx = db.transaction(STORE, "readonly");
            const req = tx.objectStore(STORE).get(pageKey(convId, gen, before));
            req.onsuccess = () => {
                const v = req.result;
                resolve(v ? { before: v.before, turns: v.turns || [], hasOlder: v.hasOlder === true } : null);
            };
            req.onerror = () => resolve(null);
        });
    }

    // 최신 턴이 바뀌면 예전 세대의 구간은 위치가 어긋난다. 그 세대만 지운다.
    async function cleanup(convId, gen) {
        const db = await openDb();
        if (!db) return;
        const prefix = `${convId}${SEP}`;
        return new Promise((resolve) => {
            const tx = db.transaction(STORE, "readwrite");
            const store = tx.objectStore(STORE);
            const req = store.openCursor(IDBKeyRange.bound(prefix, `${prefix}\uffff`));
            req.onsuccess = () => {
                const cursor = req.result;
                if (!cursor) return;
                if (cursor.value?.gen !== gen) cursor.delete();
                cursor.continue();
            };
            tx.oncomplete = () => resolve(true);
            tx.onerror = () => resolve(false);
            tx.onabort = () => resolve(false);
        });
    }

    async function clearConv(convId) {
        const db = await openDb();
        if (!db) return;
        const prefix = `${convId}${SEP}`;
        return new Promise((resolve) => {
            const tx = db.transaction(STORE, "readwrite");
            const range = IDBKeyRange.bound(prefix, `${prefix}\uffff`);
            tx.objectStore(STORE).delete(range);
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

    // 설정 > 저장공간: 보관 중인 구갂 수(바이트는 브라우저 저장소 사용량에 포함된다).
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

    T.turnPages = { put, get, cleanup, clearConv, clearAll, count, key: pageKey };
})(window.Taby);
