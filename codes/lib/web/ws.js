import crypto from "node:crypto";
import { presentedToken } from "./http/auth.js";
import { getSession, openFrame, sealFrame, transportEnabled } from "./transport-crypto.js";

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const MAX_MESSAGE_BYTES = 16 * 1024 * 1024;

function acceptKey(key) {
    return crypto
        .createHash("sha1")
        .update(String(key) + WS_GUID)
        .digest("base64");
}

class WsConn {
    constructor(req, socket, session = null) {
        this.req = req;
        this.socket = socket;
        this.session = session;
        this.sessionCloser = null;
        this.buf = Buffer.alloc(0);
        this.frags = null;
        this.handlers = new Map();
        this.closed = false;

        socket.on("data", (chunk) => this.#feed(chunk));
        socket.on("error", () => this.#teardown());
        socket.on("close", () => this.#teardown());
        socket.on("end", () => this.#teardown());
        this.pingTimer = setInterval(() => this.#ping(), 25000);
        this.pingTimer.unref?.();
    }

    #ping() {
        if (this.closed) return;
        this.#sendFrame(0x9, Buffer.alloc(0));
    }

    on(event, fn) {
        let set = this.handlers.get(event);
        if (!set) {
            set = new Set();
            this.handlers.set(event, set);
        }
        set.add(fn);
        return this;
    }

    #emit(event, ...args) {
        const set = this.handlers.get(event);
        if (!set) return;
        for (const fn of set) {
            try {
                fn(...args);
            } catch {
                // 리스너 하나의 오류가 다른 리스너 호출을 막지 않게 한다
            }
        }
    }

    #readFrame() {
        const b = this.buf;
        if (b.length < 2) return null;
        const fin = (b[0] & 0x80) !== 0;
        const opcode = b[0] & 0x0f;
        const masked = (b[1] & 0x80) !== 0;
        let len = b[1] & 0x7f;
        let off = 2;
        if (len === 126) {
            if (b.length < off + 2) return null;
            len = b.readUInt16BE(off);
            off += 2;
        } else if (len === 127) {
            if (b.length < off + 8) return null;
            len = Number(b.readBigUInt64BE(off));
            off += 8;
        }
        if (len > MAX_MESSAGE_BYTES) return { tooBig: true };
        if (!masked) return { invalid: true };
        const maskOff = off;
        off += 4;
        if (b.length < off + len) return null;
        const payload = b.subarray(off, off + len);
        const key = b.subarray(maskOff, maskOff + 4);
        const unmasked = Buffer.allocUnsafe(len);
        for (let i = 0; i < len; i++) unmasked[i] = payload[i] ^ key[i & 3];
        return { fin, opcode, payload: unmasked, end: off + len };
    }

    #emitMessage(opcode, payload) {
        if (this.session) {
            if (opcode !== 0x2) return this.#closeWith(1002);
            const plaintext = openFrame(this.session, "c2s", payload);
            if (!plaintext?.length) return this.#closeWith(1002);
            const kind = plaintext[0];
            const body = plaintext.subarray(1);
            if (kind === 1) this.#emit("message", body.toString("utf8"), false);
            else if (kind === 2) this.#emit("message", Buffer.from(body), true);
            else return this.#closeWith(1002);
            return;
        }
        this.#emit("message", opcode === 0x1 ? payload.toString("utf8") : payload, opcode === 0x2);
    }

    #handleFrame({ fin, opcode, payload }) {
        if (opcode === 0x8) {
            this.close();
            return false;
        }
        if (opcode === 0x9) {
            if (!fin || payload.length > 125) return this.#closeWith(1002);
            this.#sendFrame(0xa, payload);
            return true;
        }
        if (opcode === 0xa) return fin && payload.length <= 125 ? true : this.#closeWith(1002);
        if (opcode === 0x0 && !this.frags) return this.#closeWith(1002);
        if ((opcode === 0x1 || opcode === 0x2) && this.frags) return this.#closeWith(1002);
        if (opcode !== 0x0 && opcode !== 0x1 && opcode !== 0x2) return this.#closeWith(1002);

        if (fin && opcode !== 0x0) {
            this.#emitMessage(opcode, payload);
            return true;
        }
        if (!this.frags) this.frags = { opcode, parts: [], size: 0 };
        this.frags.parts.push(payload);
        this.frags.size += payload.length;
        if (this.frags.size > MAX_MESSAGE_BYTES) return this.#closeWith(1009);
        if (fin) {
            const full = Buffer.concat(this.frags.parts);
            const op = this.frags.opcode;
            this.frags = null;
            this.#emitMessage(op, full);
        }
        return true;
    }

    #closeWith(code) {
        this.close(code);
        return false;
    }

    #feed(chunk) {
        if (this.closed) return;
        this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
        for (;;) {
            const frame = this.#readFrame();
            if (!frame) return;
            if (frame.tooBig) {
                this.close(1009);
                return;
            }
            if (frame.invalid) {
                this.close(1002);
                return;
            }
            this.buf = this.buf.subarray(frame.end);
            if (!this.#handleFrame(frame)) return;
        }
    }

    #sendFrame(opcode, payload) {
        if (this.closed || this.socket.destroyed) return;
        const len = payload.length;
        let header;
        if (len < 126) {
            header = Buffer.from([0x80 | opcode, len]);
        } else if (len < 65536) {
            header = Buffer.allocUnsafe(4);
            header[0] = 0x80 | opcode;
            header[1] = 126;
            header.writeUInt16BE(len, 2);
        } else {
            header = Buffer.allocUnsafe(10);
            header[0] = 0x80 | opcode;
            header[1] = 127;
            header.writeBigUInt64BE(BigInt(len), 2);
        }
        try {
            this.socket.write(Buffer.concat([header, payload]));
        } catch {
            this.#teardown();
        }
    }

    send(data) {
        if (this.session) {
            if (typeof data === "string") {
                const body = Buffer.from(data, "utf8");
                this.#sendFrame(0x2, sealFrame(this.session, "s2c", Buffer.concat([Buffer.from([1]), body])));
            } else if (data) {
                const body = Buffer.isBuffer(data) ? data : Buffer.from(data);
                this.#sendFrame(0x2, sealFrame(this.session, "s2c", Buffer.concat([Buffer.from([2]), body])));
            }
            return;
        }
        if (typeof data === "string") this.#sendFrame(0x1, Buffer.from(data, "utf8"));
        else if (data) this.#sendFrame(0x2, Buffer.isBuffer(data) ? data : Buffer.from(data));
    }

    sendJson(obj) {
        try {
            this.send(JSON.stringify(obj));
        } catch {
            // 연결이 이미 끊겼으면 보낼 곳이 없으므로 무시한다
        }
    }

    close(code = 1000) {
        if (this.closed) return;
        const payload = Buffer.allocUnsafe(2);
        payload.writeUInt16BE(code, 0);
        this.#sendFrame(0x8, payload);
        this.#teardown();
    }

    #teardown() {
        if (this.closed) return;
        this.closed = true;
        clearInterval(this.pingTimer);
        if (this.session && this.sessionCloser) this.session.closers?.delete(this.sessionCloser);
        try {
            this.socket.destroy();
        } catch {
            // 이미 닫혔거나 정리된 대상이면 무시한다
        }
        this.#emit("close");
    }
}

function authorized(url, req, auth) {
    if (!auth || typeof auth.enabled !== "function" || !auth.enabled()) return true;
    if (typeof auth.verify !== "function") return false;
    const presented = presentedToken(url, req);
    return presented ? auth.verify(presented) : false;
}

export function createWsServer({ auth = {} } = {}) {
    const routes = [];
    const open = new Map();

    function add(pathPrefix, handler) {
        routes.push({ pathPrefix, handler });
    }

    function handleUpgrade(req, socket, head) {
        const url = new URL(req.url || "/", "http://localhost");
        const key = req.headers["sec-websocket-key"];
        const upgrade = String(req.headers.upgrade || "").toLowerCase();
        const version = String(req.headers["sec-websocket-version"] || "");
        const connection = String(req.headers.connection || "")
            .toLowerCase()
            .split(",")
            .map((part) => part.trim());
        const keyValid = typeof key === "string" && Buffer.from(key, "base64").length === 16;
        if (req.method !== "GET" || upgrade !== "websocket" || !connection.includes("upgrade") || !keyValid) {
            socket.write("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
            socket.destroy();
            return;
        }
        if (version !== "13") {
            socket.write("HTTP/1.1 426 Upgrade Required\r\nSec-WebSocket-Version: 13\r\nConnection: close\r\n\r\n");
            socket.destroy();
            return;
        }
        const hit = routes.find((r) => url.pathname.startsWith(r.pathPrefix));
        let session = null;
        if (transportEnabled()) {
            session = getSession(url.searchParams.get("sid") || "");
            const authEnabled = Boolean(auth && typeof auth.enabled === "function" && auth.enabled());
            const sessionOk = session && (!authEnabled || (session.token && typeof auth.verify === "function" && auth.verify(session.token)));
            if (!hit || !sessionOk) {
                socket.write("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
                socket.destroy();
                return;
            }
        } else if (!hit || !authorized(url, req, auth)) {
            socket.write("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
            socket.destroy();
            return;
        }
        socket.setNoDelay(true);
        socket.setTimeout(0);
        socket.write(
            "HTTP/1.1 101 Switching Protocols\r\n" +
                "Upgrade: websocket\r\n" +
                "Connection: Upgrade\r\n" +
                `Sec-WebSocket-Accept: ${acceptKey(key)}\r\n\r\n`,
        );
        const conn = new WsConn(req, socket, session);
        if (session) {
            conn.sessionCloser = () => conn.close(1008);
            session.closers?.add(conn.sessionCloser);
        }
        open.set(conn, session ? session.token : presentedToken(url, req));
        conn.on("close", () => open.delete(conn));
        if (head?.length) socket.unshift(head);
        hit.handler(conn, req, url);
    }

    function dropRevoked() {
        if (!auth || typeof auth.enabled !== "function" || !auth.enabled()) return;
        for (const [conn, token] of [...open]) if (!token || !auth.verify(token)) conn.close(1008);
    }

    return { add, handleUpgrade, dropRevoked };
}
