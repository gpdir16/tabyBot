import zlib from "node:zlib";

export const COMPRESSIBLE =
    /^(?:text\/(?:html|plain|css|javascript|markdown|csv|xml|event-stream)|application\/(?:json|javascript|manifest\+json|problem\+json)|image\/svg\+xml)(?:;|$)/;
export const MIN_COMPRESS_BYTES = 1024;

export function pickEncoding(req) {
    const accept = String(req?.headers?.["accept-encoding"] || "");
    if (!accept) return "";
    const quality = new Map();
    for (const part of accept.split(",")) {
        const [rawName, ...params] = part.split(";");
        const name = rawName.trim().toLowerCase();
        if (!name) continue;
        let q = 1;
        for (const param of params) {
            const [rawKey, rawValue] = param.split("=");
            if (rawKey?.trim().toLowerCase() !== "q") continue;
            const parsed = Number(rawValue?.trim());
            q = Number.isFinite(parsed) ? parsed : 0;
            break;
        }
        if (q <= 0) continue;
        quality.set(name, Math.max(quality.get(name) ?? 0, q));
    }
    const wildcard = quality.get("*") ?? 0;
    const br = quality.get("br") ?? wildcard;
    const gzip = quality.get("gzip") ?? wildcard;
    if (br <= 0 && gzip <= 0) return "";
    return br >= gzip ? "br" : "gzip";
}

export function compress(buffer, encoding) {
    if (encoding === "br") {
        return zlib.brotliCompressSync(buffer, {
            params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: buffer.length },
        });
    }
    if (encoding === "gzip") return zlib.gzipSync(buffer, { level: 6 });
    throw new TypeError(`unsupported encoding: ${encoding}`);
}

function normalizeTag(tag) {
    return String(tag || "")
        .trim()
        .replace(/^W\//, "");
}

export function etagMatches(req, etag) {
    const header = String(req?.headers?.["if-none-match"] || "");
    if (!header) return false;
    const current = normalizeTag(etag);
    if (!current) return false;
    return header.split(",").some((raw) => {
        const candidate = raw.trim();
        if (candidate === "*") return true;
        return normalizeTag(candidate) === current;
    });
}

export function sendJson(res, status, body, req = null) {
    let payload = Buffer.from(JSON.stringify(body), "utf8");
    const noBody = (status >= 100 && status < 200) || status === 204 || status === 304;
    const headers = { "Cache-Control": "no-store" };
    if (!noBody) {
        headers["Content-Type"] = "application/json; charset=utf-8";
        const encoding = payload.length >= MIN_COMPRESS_BYTES ? pickEncoding(req) : "";
        if (encoding) {
            payload = compress(payload, encoding);
            headers["Content-Encoding"] = encoding;
            headers.Vary = "Accept-Encoding";
        }
        headers["Content-Length"] = payload.length;
    }
    res.writeHead(status, headers);
    if (noBody || req?.method === "HEAD") res.end();
    else res.end(payload);
}

export async function readRawBody(req, limitBytes) {
    const declared = Number(req.headers?.["content-length"]);
    if (Number.isFinite(declared) && declared > limitBytes) throw new Error("payload too large");
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
        size += chunk.length;
        if (size > limitBytes) throw new Error("payload too large");
        chunks.push(chunk);
    }
    return Buffer.concat(chunks);
}

export async function readJsonBody(req, limitBytes = 20 * 1024 * 1024) {
    const raw = (await readRawBody(req, limitBytes)).toString("utf8").trim();
    if (!raw) return {};
    try {
        return JSON.parse(raw);
    } catch (err) {
        err.code = "BAD_JSON";
        throw err;
    }
}

export function createSse() {
    let sseSubscribe = null;
    let seqNow = () => 0;
    const connections = new Set();

    function openSse(req, res, token) {
        res.writeHead(200, {
            "Content-Type": "text/event-stream",
            "Cache-Control": "no-store",
            Connection: "keep-alive",
            "X-Accel-Buffering": "no",
        });
        req.socket.setKeepAlive(true);
        req.socket.setTimeout(0);
        res.on("error", () => {
            /* 정리는 close에서 한다 */
        });
        req.on("error", () => {
            /* 정리는 close에서 한다 */
        });
        res.write(`data: ${JSON.stringify({ type: "hello", seq: seqNow() })}\n\n`);
        // 프록시와 방화벽이 유휴 연결을 끊지 않게 주기적으로 데이터를 보낸다.
        const heartbeat = setInterval(() => {
            if (!res.destroyed) res.write(`data: ${JSON.stringify({ type: "ping" })}\n\n`);
        }, 15_000);
        const unsubscribe = sseSubscribe
            ? sseSubscribe((payload) => {
                  if (!res.destroyed) res.write(`data: ${payload}\n\n`);
              })
            : () => {
                  /* 구독할 이벤트 버스가 없으면 해제할 것도 없다 */
              };
        let closed = false;
        const connection = { token, close: null };
        const close = () => {
            if (closed) return;
            closed = true;
            connections.delete(connection);
            clearInterval(heartbeat);
            unsubscribe();
            if (!res.destroyed) res.end();
        };
        connection.close = close;
        req.on("close", close);
        res.on("close", close);
        connections.add(connection);
        return close;
    }

    function openEncrypted(req, res, token, seal) {
        res.writeHead(200, {
            "Content-Type": "application/octet-stream",
            "Cache-Control": "no-store",
            Connection: "keep-alive",
            "X-Accel-Buffering": "no",
        });
        req.socket?.setKeepAlive?.(true);
        req.socket?.setTimeout?.(0);
        res.on("error", () => {
            /* 정리는 close에서 한다 */
        });
        req.on("error", () => {
            /* 정리는 close에서 한다 */
        });
        const send = (payload) => {
            if (res.destroyed) return;
            const plain = Buffer.isBuffer(payload) ? payload : Buffer.from(typeof payload === "string" ? payload : JSON.stringify(payload), "utf8");
            const frame = seal(plain);
            const head = Buffer.allocUnsafe(4);
            head.writeUInt32BE(frame.length, 0);
            res.write(Buffer.concat([head, frame]));
        };
        send({ type: "hello", seq: seqNow() });
        const heartbeat = setInterval(() => send({ type: "ping" }), 15_000);
        const unsubscribe = sseSubscribe
            ? sseSubscribe((payload) => send(payload))
            : () => {
                  /* 구독할 이벤트 버스가 없으면 해제할 것도 없다 */
              };
        let closed = false;
        const connection = { token, close: null };
        const close = () => {
            if (closed) return;
            closed = true;
            connections.delete(connection);
            clearInterval(heartbeat);
            unsubscribe();
            if (!res.destroyed) res.end();
        };
        connection.close = close;
        req.on("close", close);
        res.on("close", close);
        connections.add(connection);
        return close;
    }

    function closeWhere(drop) {
        for (const { token, close } of [...connections]) if (drop(token)) close();
    }

    return {
        openSse,
        openEncrypted,
        closeWhere,
        setSseSubscribe(fn) {
            sseSubscribe = fn;
        },
        setSeqNow(fn) {
            seqNow = typeof fn === "function" ? fn : () => 0;
        },
    };
}
