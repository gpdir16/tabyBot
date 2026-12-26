(() => {
    "use strict";

    const VERSION = 1;
    const LABEL = "tabybot-transport-v1";
    const REPLAY_WINDOW = 2048;
    const SESSION_INVALID_CODES = new Set(["transport_session_invalid", "transport_session_expired"]);

    const enc = new TextEncoder();
    const dec = new TextDecoder();

    let info = null;
    let session = null;
    let sessionPromise = null;
    let kemPromise = null;
    let txChain = Promise.resolve();
    let rxChain = Promise.resolve();

    function b64u(bytes) {
        let bin = "";
        for (let i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i]);
        return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    }

    function b64uDecode(text) {
        const padded = String(text).replace(/-/g, "+").replace(/_/g, "/") + "===".slice((String(text).length + 3) % 4);
        const bin = atob(padded);
        const out = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
        return out;
    }

    function bytesFrom(value) {
        if (value instanceof Uint8Array) return value;
        if (value instanceof ArrayBuffer) return new Uint8Array(value);
        if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
        return value;
    }

    function concat(...parts) {
        let total = 0;
        for (const part of parts) total += part.length;
        const out = new Uint8Array(total);
        let offset = 0;
        for (const part of parts) {
            out.set(part, offset);
            offset += part.length;
        }
        return out;
    }

    function loadKem() {
        kemPromise ??= import("/assets/vendor/noble/post-quantum/ml-kem.js");
        return kemPromise;
    }

    function aad(sid, dir) {
        return concat(enc.encode(LABEL), enc.encode(dir), enc.encode(sid));
    }

    function shiftWindow(window, delta) {
        if (delta >= REPLAY_WINDOW) {
            window.fill(0);
            return;
        }
        const byteShift = Math.floor(delta / 8);
        const bitShift = delta % 8;
        for (let i = window.length - 1; i >= 0; i -= 1) {
            const from = i - byteShift;
            let value = from >= 0 ? window[from] << bitShift : 0;
            if (bitShift && from - 1 >= 0) value |= window[from - 1] >>> (8 - bitShift);
            window[i] = value & 0xff;
        }
    }

    function replayCheck(s, counter) {
        if (counter > s.rxMax) return true;
        const offset = s.rxMax - counter;
        if (offset >= REPLAY_WINDOW) return false;
        return (s.rxWindow[Math.floor(offset / 8)] & (1 << (offset % 8))) === 0;
    }

    function replayRecord(s, counter) {
        if (counter > s.rxMax) {
            shiftWindow(s.rxWindow, counter - s.rxMax);
            s.rxMax = counter;
            s.rxWindow[0] |= 1;
            return;
        }
        const offset = s.rxMax - counter;
        s.rxWindow[Math.floor(offset / 8)] |= 1 << (offset % 8);
    }

    async function seal(s, plaintext) {
        const counter = s.tx;
        s.tx += 1;
        const nonce = new Uint8Array(12);
        new DataView(nonce.buffer).setBigUint64(4, BigInt(counter));
        const ciphertext = new Uint8Array(
            await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce, additionalData: aad(s.sid, "c2s") }, s.c2sKey, plaintext),
        );
        return concat(nonce, ciphertext);
    }

    async function open(s, frame) {
        if (!(frame instanceof Uint8Array) || frame.length < 28) throw new Error("bad_frame");
        const nonce = frame.subarray(0, 12);
        const view = new DataView(nonce.buffer, nonce.byteOffset, 12);
        if (view.getUint32(0) !== 0) throw new Error("bad_nonce");
        const counter = Number(view.getBigUint64(4));
        if (!Number.isSafeInteger(counter) || !replayCheck(s, counter)) throw new Error("replay");
        const plaintext = new Uint8Array(
            await crypto.subtle.decrypt({ name: "AES-GCM", iv: nonce, additionalData: aad(s.sid, "s2c") }, s.s2cKey, frame.subarray(12)),
        );
        replayRecord(s, counter);
        return plaintext;
    }

    function sealSerialized(s, plaintext) {
        const run = () => seal(s, plaintext);
        const result = txChain.then(run, run);
        txChain = result.then(
            () => undefined,
            () => undefined,
        );
        return result;
    }

    function openSerialized(s, frame) {
        const run = () => open(s, frame);
        const result = rxChain.then(run, run);
        rxChain = result.then(
            () => undefined,
            () => undefined,
        );
        return result;
    }

    async function fetchStatus() {
        const res = await fetch("/api/transport/status", { cache: "no-store" });
        if (!res.ok) return { enabled: false };
        return res.json();
    }

    async function detect(force = false) {
        if (!force && info) return info;
        try {
            info = await fetchStatus();
        } catch {
            info = { enabled: false };
        }
        return info;
    }

    function dropSession() {
        session = null;
        sessionPromise = null;
        txChain = Promise.resolve();
        rxChain = Promise.resolve();
    }

    async function handshake() {
        const kem = await loadKem();
        const kpX = await crypto.subtle.generateKey({ name: "X25519" }, true, ["deriveBits"]);
        const pkX = new Uint8Array(await crypto.subtle.exportKey("raw", kpX.publicKey));
        const kpM = kem.ml_kem1024.keygen();
        const res = await fetch("/api/transport/handshake", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ v: VERSION, pkX: b64u(pkX), pkM: b64u(kpM.publicKey) }),
            cache: "no-store",
        });
        if (!res.ok) {
            const err = new Error("handshake_failed");
            err.status = res.status;
            throw err;
        }
        const reply = await res.json();
        const pkXServer = b64uDecode(reply.pkX);
        const ctM = b64uDecode(reply.ctM);
        const serverKey = await crypto.subtle.importKey("raw", pkXServer, { name: "X25519" }, false, []);
        const ssX = new Uint8Array(await crypto.subtle.deriveBits({ name: "X25519", public: serverKey }, kpX.privateKey, 256));
        const ssM = kem.ml_kem1024.decapsulate(ctM, kpM.secretKey);
        const transcript = concat(enc.encode(LABEL), pkX, kpM.publicKey, pkXServer, ctM);
        const salt = new Uint8Array(await crypto.subtle.digest("SHA-512", transcript));
        const ikm = concat(ssM, ssX);
        const hkdfKey = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
        const okm = new Uint8Array(
            await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-512", salt, info: enc.encode(`${LABEL}-keys`) }, hkdfKey, 512),
        );
        const c2sKey = await crypto.subtle.importKey("raw", okm.slice(0, 32), "AES-GCM", false, ["encrypt"]);
        const s2cKey = await crypto.subtle.importKey("raw", okm.slice(32, 64), "AES-GCM", false, ["decrypt"]);
        session = { sid: reply.sid, c2sKey, s2cKey, tx: 0, rxMax: -1, rxWindow: new Uint8Array(REPLAY_WINDOW / 8) };
        txChain = Promise.resolve();
        rxChain = Promise.resolve();
        return session;
    }

    function ensureSession() {
        if (session) return Promise.resolve(session);
        sessionPromise ??= handshake().catch((err) => {
            sessionPromise = null;
            throw err;
        });
        return sessionPromise;
    }

    async function ensure() {
        if (info && info.enabled === false) return false;
        if (!info) await detect();
        if (!info?.enabled) return false;
        await ensureSession();
        return true;
    }

    function transportError(code, status) {
        const err = new Error(code);
        err.code = code;
        err.status = status || 0;
        return err;
    }

    async function readError(res) {
        try {
            const data = await res.json();
            return data?.error || "";
        } catch {
            return "";
        }
    }

    async function rpc(method, path, opts = {}, retried = false) {
        const s = await ensureSession();
        const headers = { ...(opts.headers || {}) };
        delete headers["Content-Type"];
        delete headers["X-File-Name"];
        delete headers.Authorization;
        const envelope = {
            m: method,
            u: path,
            t: opts.token || "",
            h: headers,
            ct: opts.contentType || "",
            fn: opts.fileName || "",
            b: opts.body ? b64u(bytesFrom(opts.body)) : null,
        };
        const frame = await sealSerialized(s, enc.encode(JSON.stringify(envelope)));
        const res = await fetch("/api/transport/rpc", {
            method: "POST",
            headers: { "Content-Type": "application/octet-stream", "X-Taby-Session": s.sid },
            body: frame,
            cache: "no-store",
        });
        if (!res.ok) {
            const code = await readError(res);
            if (code === "transport_disabled") {
                info = { enabled: false };
                dropSession();
                throw transportError("transport_disabled", res.status);
            }
            if (SESSION_INVALID_CODES.has(code) && !retried) {
                dropSession();
                return rpc(method, path, opts, true);
            }
            throw transportError(code || "transport_failed", res.status);
        }
        const sealed = new Uint8Array(await res.arrayBuffer());
        const plaintext = await openSerialized(s, sealed);
        const reply = JSON.parse(dec.decode(plaintext));
        const responseHeaders = reply.h || {};
        const bodyBytes = reply.b ? b64uDecode(reply.b) : new Uint8Array(0);
        return {
            status: reply.s,
            ok: reply.s >= 200 && reply.s < 300,
            headers: {
                get(name) {
                    const key = String(name).toLowerCase();
                    return Object.hasOwn(responseHeaders, key) ? responseHeaders[key] : null;
                },
            },
            text: async () => dec.decode(bodyBytes),
            arrayBuffer: async () => bodyBytes.buffer.slice(bodyBytes.byteOffset, bodyBytes.byteOffset + bodyBytes.byteLength),
        };
    }

    async function streamEvents(token, signal, onPayload) {
        let s = await ensureSession();
        const start = async () => {
            const frame = await sealSerialized(s, enc.encode(JSON.stringify({ t: token || "" })));
            return fetch("/api/transport/events", {
                method: "POST",
                headers: { "Content-Type": "application/octet-stream", "X-Taby-Session": s.sid },
                body: frame,
                signal,
            });
        };
        let res = await start();
        if (!res.ok) {
            const code = await readError(res);
            if (SESSION_INVALID_CODES.has(code)) {
                dropSession();
                s = await ensureSession();
                res = await start();
            }
        }
        if (res.status === 401) {
            const err = transportError("unauthorized", 401);
            throw err;
        }
        if (!res.ok || !res.body) {
            const code = res.ok ? "stream_failed" : await readError(res);
            if (code === "transport_disabled") {
                info = { enabled: false };
                dropSession();
            }
            throw transportError(code || "stream_failed", res.status);
        }
        const reader = res.body.getReader();
        let pending = new Uint8Array(0);
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            pending = pending.length ? concat(pending, value) : value;
            for (;;) {
                if (pending.length < 4) break;
                const length = new DataView(pending.buffer, pending.byteOffset, 4).getUint32(0);
                if (pending.length < 4 + length) break;
                const frame = pending.slice(4, 4 + length);
                pending = pending.slice(4 + length);
                const plaintext = await openSerialized(s, frame);
                onPayload(dec.decode(plaintext));
            }
        }
    }

    function wsEndpoint(path, params) {
        const proto = location.protocol === "https:" ? "wss:" : "ws:";
        const qs = new URLSearchParams(params || {});
        if (session?.sid) qs.set("sid", session.sid);
        else {
            const token = T_apiToken();
            if (token) qs.set("token", token);
        }
        const query = qs.toString();
        return `${proto}//${location.host}${path}${query ? `?${query}` : ""}`;
    }

    async function openWs(path, params) {
        const active = await ensure();
        if (!active) return new WebSocket(wsEndpoint(path, params));
        const s = await ensureSession();
        const socket = new WebSocket(wsEndpoint(path, params));
        socket.binaryType = "arraybuffer";
        let sendChain = Promise.resolve();
        let recvChain = Promise.resolve();
        const wrapper = {
            onopen: null,
            onmessage: null,
            onclose: null,
            onerror: null,
            get readyState() {
                return socket.readyState;
            },
            send(data) {
                const text = typeof data === "string";
                const payload = text ? enc.encode(data) : new Uint8Array(data);
                const framed = concat(new Uint8Array([text ? 1 : 2]), payload);
                sendChain = sendChain.then(async () => {
                    const sealed = await sealSerialized(s, framed);
                    if (socket.readyState === WebSocket.OPEN) socket.send(sealed);
                });
                sendChain.catch(() => {
                    // 전송 실패는 소켓 종료로 이어진다
                });
            },
            close(code) {
                socket.close(code);
            },
        };
        socket.onopen = () => wrapper.onopen?.({});
        socket.onerror = (ev) => wrapper.onerror?.(ev);
        socket.onclose = (ev) => wrapper.onclose?.(ev);
        socket.onmessage = (ev) => {
            recvChain = recvChain.then(async () => {
                if (!(ev.data instanceof ArrayBuffer)) throw new Error("bad_frame");
                const plaintext = await openSerialized(s, new Uint8Array(ev.data));
                if (!plaintext.length) return;
                const kind = plaintext[0];
                const body = plaintext.subarray(1);
                if (kind === 1) wrapper.onmessage?.({ data: dec.decode(body) });
                else wrapper.onmessage?.({ data: body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength) });
            });
            recvChain = recvChain.catch(() => {
                socket.close(1002);
            });
        };
        return wrapper;
    }

    async function mediaUrl(href) {
        if (!(await ensure())) return href;
        const url = new URL(href, location.origin);
        const path = `${url.pathname}${url.search}`;
        const res = await rpc("GET", path, { token: T_apiToken() });
        if (!res.ok) return "";
        const type = res.headers.get("content-type") || "application/octet-stream";
        const bytes = await res.arrayBuffer();
        return URL.createObjectURL(new Blob([bytes], { type }));
    }

    function T_apiToken() {
        try {
            return localStorage.getItem("tabybot.web.token") || "";
        } catch {
            return "";
        }
    }

    window.TabyTransport = {
        VERSION,
        detect,
        ensure,
        rpc,
        streamEvents,
        openWs,
        mediaUrl,
        isActive: () => Boolean(info?.enabled && session),
        enabled: () => info?.enabled === true,
        reset: dropSession,
    };
    window.Taby = window.Taby ?? {};
    window.Taby.transport = window.TabyTransport;
})();
