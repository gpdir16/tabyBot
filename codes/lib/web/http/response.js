import zlib from "node:zlib";

export const COMPRESSIBLE = /^(text\/|application\/(json|javascript|manifest\+json)|image\/svg\+xml)/;
export const MIN_COMPRESS_BYTES = 1024;

export function pickEncoding(req) {
    const accept = String(req?.headers?.["accept-encoding"] || "");
    if (/\bbr\b/.test(accept)) return "br";
    if (/\bgzip\b/.test(accept)) return "gzip";
    return "";
}

export function compress(buffer, encoding) {
    if (encoding === "br") {
        return zlib.brotliCompressSync(buffer, {
            params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: buffer.length },
        });
    }
    return zlib.gzipSync(buffer, { level: 6 });
}

export function etagMatches(req, etag) {
    const header = String(req?.headers?.["if-none-match"] || "");
    if (!header) return false;
    return header.split(",").some((tag) => tag.trim().replace(/^W\//, "") === etag);
}

export function sendJson(res, status, body, req = null) {
    let payload = Buffer.from(JSON.stringify(body), "utf8");
    const headers = {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
    };
    const encoding = payload.length >= MIN_COMPRESS_BYTES ? pickEncoding(req) : "";
    if (encoding) {
        payload = compress(payload, encoding);
        headers["Content-Encoding"] = encoding;
        headers.Vary = "Accept-Encoding";
    }
    headers["Content-Length"] = payload.length;
    res.writeHead(status, headers);
    res.end(payload);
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

    function closeWhere(drop) {
        for (const { token, close } of [...connections]) if (drop(token)) close();
    }

    return {
        openSse,
        closeWhere,
        setSseSubscribe(fn) {
            sseSubscribe = fn;
        },
        setSeqNow(fn) {
            seqNow = typeof fn === "function" ? fn : () => 0;
        },
    };
}
