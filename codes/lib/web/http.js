import { Writable } from "node:stream";
import { createAuthGate, presentedToken } from "./http/auth.js";
import { createSse, readJsonBody, readRawBody, sendJson } from "./http/response.js";
import { createStaticServer, headOnly } from "./http/static.js";
import {
    createHandshake,
    decodeB64u,
    dropSession,
    dropUnauthorizedSessions,
    getSession,
    openFrame,
    sealFrame,
    TRANSPORT_INFO,
    transportEnabled,
} from "./transport-crypto.js";

const MAX_TRANSPORT_BODY = 64 * 1024 * 1024;
const TRANSPORT_METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"]);
const DROPPED_RESPONSE_HEADERS = new Set(["content-length", "content-encoding", "connection", "transfer-encoding", "keep-alive"]);
const DROPPED_ENVELOPE_HEADERS = new Set(["content-type", "authorization", "content-length", "host", "x-taby-session"]);

function compilePattern(pattern) {
    const keys = [];
    const source = pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/:([A-Za-z0-9_]+)/g, (_, key) => {
        keys.push(key);
        return "([^/]+)";
    });
    return { regex: new RegExp(`^${source}$`), keys };
}

function extractParams(route, match) {
    const params = {};
    for (let i = 0; i < route.keys.length; i += 1) {
        try {
            params[route.keys[i]] = decodeURIComponent(match[i + 1]);
        } catch {
            return null;
        }
    }
    return params;
}

function sendUnauthorized(res) {
    const payload = JSON.stringify({ error: "unauthorized" });
    res.writeHead(401, {
        "WWW-Authenticate": 'Bearer realm="tabyBot"',
        "Content-Type": "application/json; charset=utf-8",
        "Content-Length": Buffer.byteLength(payload),
        "Cache-Control": "no-store",
    });
    res.end(payload);
}

function sendHandlerError(req, res, url, err) {
    if (!res.headersSent && err?.code === "BAD_JSON") {
        sendJson(res, 400, { error: "invalid_json" });
        return;
    }
    console.error(`tabyBot: ${req.method} ${url.pathname} failed:`, err?.stack || err);
    if (res.headersSent) {
        res.end();
        return;
    }
    const tooLarge = err?.code === "UPLOAD_TOO_LARGE" || /payload too large/i.test(err?.message || "");
    sendJson(res, tooLarge ? 413 : 500, { error: tooLarge ? "upload_too_large" : "internal_error" }, req);
}

export function setSecurityHeaders(res) {
    if (typeof res?.setHeader !== "function") return;
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
    res.setHeader(
        "Content-Security-Policy",
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https: http:; font-src 'self'; connect-src 'self' blob:; media-src 'self' blob:; frame-src 'self' blob: data:; object-src 'none'; base-uri 'self'; form-action 'self'; worker-src 'self' blob:; manifest-src 'self'",
    );
}

class CaptureResponse extends Writable {
    constructor() {
        super();
        this.statusCode = 200;
        this.headersSent = false;
        this.headersMap = new Map();
        this.chunks = [];
    }

    setHeader(name, value) {
        this.headersMap.set(String(name).toLowerCase(), String(value));
    }

    getHeader(name) {
        return this.headersMap.get(String(name).toLowerCase());
    }

    removeHeader(name) {
        this.headersMap.delete(String(name).toLowerCase());
    }

    writeHead(status, headers) {
        this.statusCode = status;
        for (const [name, value] of Object.entries(headers || {})) this.setHeader(name, value);
        this.headersSent = true;
        return this;
    }

    flushHeaders() {
        this.headersSent = true;
    }

    _write(chunk, encoding, callback) {
        this.chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, encoding));
        callback();
    }

    body() {
        return Buffer.concat(this.chunks);
    }

    waitDone() {
        if (this.writableFinished || this.destroyed) return Promise.resolve();
        return new Promise((resolve) => {
            const done = () => resolve();
            this.once("finish", done);
            this.once("close", done);
            this.once("error", done);
        });
    }
}

function envelopeHeaders(env, token) {
    const headers = {};
    if (env.h && typeof env.h === "object" && !Array.isArray(env.h)) {
        for (const [name, value] of Object.entries(env.h)) {
            if (typeof value !== "string") continue;
            const key = name.toLowerCase();
            if (DROPPED_ENVELOPE_HEADERS.has(key)) continue;
            headers[key] = value;
        }
    }
    if (typeof env.ct === "string" && env.ct) headers["content-type"] = env.ct;
    if (typeof env.fn === "string" && env.fn) headers["x-file-name"] = env.fn;
    if (token) headers.authorization = `Bearer ${token}`;
    return headers;
}

function sendSealed(res, session, status, headers, body) {
    const envelope = {
        s: status,
        h: headers,
        b: body?.length ? Buffer.from(body).toString("base64") : "",
    };
    const frame = sealFrame(session, "s2c", Buffer.from(JSON.stringify(envelope), "utf8"));
    res.writeHead(200, {
        "Content-Type": "application/octet-stream",
        "Cache-Control": "no-store",
        "Content-Length": frame.length,
    });
    res.end(frame);
}

export function createRouter({ publicDir, auth = {} }) {
    const routes = [];
    const routesByMethod = new Map();
    const staticRoutes = new Map();
    const authorized = createAuthGate(auth);
    const serveStatic = createStaticServer({ publicDir });
    const sse = createSse();
    const publicPaths = new Set(Array.isArray(auth.publicPaths) ? auth.publicPaths : []);

    function transportAuthEnabled() {
        const enabled = auth?.enabled;
        return typeof enabled === "function" ? enabled() === true : enabled === true;
    }

    function verifyToken(token) {
        return typeof auth?.verify === "function" ? auth.verify(token) === true : false;
    }

    function add(method, pattern, handler) {
        const { regex, keys } = compilePattern(pattern);
        const route = { method, pattern, regex, keys, handler };
        routes.push(route);
        let list = routesByMethod.get(method);
        if (!list) {
            list = [];
            routesByMethod.set(method, list);
        }
        list.push(route);
        if (!pattern.includes(":")) staticRoutes.set(`${method} ${pattern}`, route);
    }

    function buildContext(req, res, url, params) {
        return {
            req,
            res,
            params,
            query: Object.fromEntries(url.searchParams),
            token: presentedToken(url, req),
            json: () => readJsonBody(req),
            raw: (limitBytes) => readRawBody(req, limitBytes),
            sendJson: (status, body) => sendJson(res, status, body, req),
            json200: (body) => sendJson(res, 200, body, req),
            json400: (error) => sendJson(res, 400, { error }),
            json404: () => sendJson(res, 404, { error: "not_found" }),
            json409: (error, extra = {}) => sendJson(res, 409, { error, ...extra }),
            json413: (error, extra = {}) => sendJson(res, 413, { error, ...extra }),
            sse: () => sse.openSse(req, res, presentedToken(url, req)),
        };
    }

    async function runRoute(req, res, url) {
        const matched = staticRoutes.get(`${req.method} ${url.pathname}`);
        const candidates = matched ? [matched] : routesByMethod.get(req.method) || [];
        for (const route of candidates) {
            const match = matched ? [url.pathname] : url.pathname.match(route.regex);
            if (!match) continue;
            const params = extractParams(route, match);
            if (!params) {
                sendJson(res, 400, { error: "bad_path" }, req);
                return true;
            }
            try {
                await route.handler(buildContext(req, res, url, params));
            } catch (err) {
                sendHandlerError(req, res, url, err);
            }
            return true;
        }
        return false;
    }

    function authenticateSession(session, token) {
        if (session.token) {
            if (token !== session.token || !verifyToken(session.token)) {
                dropSession(session);
                return { error: "transport_session_invalid" };
            }
            return { token: session.token };
        }
        if (token && verifyToken(token)) session.token = token;
        return { token: session.token };
    }

    async function handleHandshake(req, res) {
        const reply = createHandshake(await readJsonBody(req, 64 * 1024));
        if (reply.error) {
            sendJson(res, 400, { error: reply.error }, req);
            return;
        }
        sendJson(res, 200, reply, req);
    }

    async function handleRpc(req, res) {
        const session = getSession(String(req.headers["x-taby-session"] || ""));
        if (!session) {
            sendJson(res, 410, { error: "transport_session_invalid" }, req);
            return;
        }
        const plaintext = openFrame(session, "c2s", await readRawBody(req, MAX_TRANSPORT_BODY));
        if (!plaintext) {
            sendJson(res, 400, { error: "bad_frame" }, req);
            return;
        }
        let env;
        try {
            env = JSON.parse(plaintext.toString("utf8"));
        } catch {
            sendJson(res, 400, { error: "bad_envelope" }, req);
            return;
        }
        const method = String(env?.m || "");
        const rawUrl = String(env?.u || "");
        if (!TRANSPORT_METHODS.has(method) || !rawUrl.startsWith("/api/")) {
            sendJson(res, 400, { error: "bad_envelope" }, req);
            return;
        }
        const authResult = authenticateSession(session, typeof env.t === "string" ? env.t : "");
        if (authResult.error) {
            sendJson(res, 410, { error: authResult.error }, req);
            return;
        }
        const innerUrl = new URL(rawUrl, "http://localhost");
        if (innerUrl.pathname.startsWith("/api/transport") || innerUrl.pathname === "/api/events") {
            sendSealed(res, session, 400, { "content-type": "application/json; charset=utf-8" }, Buffer.from(JSON.stringify({ error: "bad_path" })));
            return;
        }
        if (transportAuthEnabled() && !publicPaths.has(innerUrl.pathname) && !session.token) {
            sendSealed(
                res,
                session,
                401,
                { "content-type": "application/json; charset=utf-8" },
                Buffer.from(JSON.stringify({ error: "unauthorized" })),
            );
            return;
        }
        let body = Buffer.alloc(0);
        if (typeof env.b === "string" && env.b) {
            body = decodeB64u(env.b);
            if (!body || body.length > MAX_TRANSPORT_BODY) {
                sendJson(res, 413, { error: "upload_too_large" }, req);
                return;
            }
        }
        const innerReq = {
            method,
            url: `${innerUrl.pathname}${innerUrl.search}`,
            headers: envelopeHeaders(env, session.token),
            socket: {},
            on() {
                return this;
            },
            once() {
                return this;
            },
            resume() {
                return this;
            },
            *[Symbol.asyncIterator]() {
                if (body.length) yield body;
            },
        };
        if (body.length) innerReq.headers["content-length"] = String(body.length);
        const capture = new CaptureResponse();
        const handled = await runRoute(innerReq, capture, innerUrl);
        if (!handled) sendJson(capture, 404, { error: "not_found" }, innerReq);
        await capture.waitDone();
        const headers = {};
        for (const [name, value] of capture.headersMap) {
            if (!DROPPED_RESPONSE_HEADERS.has(name)) headers[name] = value;
        }
        sendSealed(res, session, capture.statusCode, headers, capture.body());
    }

    async function handleEvents(req, res) {
        if (req.method !== "POST") {
            sendJson(res, 405, { error: "method_not_allowed" }, req);
            return;
        }
        const session = getSession(String(req.headers["x-taby-session"] || ""));
        if (!session) {
            sendJson(res, 410, { error: "transport_session_invalid" }, req);
            return;
        }
        const plaintext = openFrame(session, "c2s", await readRawBody(req, 64 * 1024));
        if (!plaintext) {
            sendJson(res, 400, { error: "bad_frame" }, req);
            return;
        }
        let env;
        try {
            env = JSON.parse(plaintext.toString("utf8"));
        } catch {
            sendJson(res, 400, { error: "bad_envelope" }, req);
            return;
        }
        const authResult = authenticateSession(session, typeof env?.t === "string" ? env.t : "");
        if (authResult.error) {
            sendJson(res, 410, { error: authResult.error }, req);
            return;
        }
        if (transportAuthEnabled() && !session.token) {
            sendJson(res, 401, { error: "unauthorized" }, req);
            return;
        }
        const close = sse.openEncrypted(req, res, session.token || "", (payload) => sealFrame(session, "s2c", payload));
        session.closers.add(close);
    }

    async function handle(req, res) {
        setSecurityHeaders(res);
        const url = new URL(req.url || "/", "http://localhost");

        const rawPath = (req.url || "/").split(/[?#]/)[0] || "/";
        if (/\/{2,}/.test(rawPath) && (req.method === "GET" || req.method === "HEAD")) {
            const target = rawPath.replace(/\/{2,}/g, "/") + url.search;
            res.writeHead(301, { Location: target, "Cache-Control": "no-store" });
            res.end();
            return;
        }

        const pathname = url.pathname;
        if (pathname === "/api/transport/status" && req.method === "GET") {
            sendJson(res, 200, { enabled: transportEnabled(), ...TRANSPORT_INFO }, req);
            return;
        }
        if (pathname === "/api/transport/handshake" || pathname === "/api/transport/rpc" || pathname === "/api/transport/events") {
            if (!transportEnabled()) {
                sendJson(res, 404, { error: "transport_disabled" }, req);
                return;
            }
            try {
                if (pathname === "/api/transport/handshake" && req.method === "POST") await handleHandshake(req, res);
                else if (pathname === "/api/transport/rpc" && req.method === "POST") await handleRpc(req, res);
                else if (pathname === "/api/transport/events") await handleEvents(req, res);
                else sendJson(res, 405, { error: "method_not_allowed" }, req);
            } catch (err) {
                sendHandlerError(req, res, url, err);
            }
            return;
        }
        if (pathname.startsWith("/api/") && transportEnabled()) {
            sendJson(res, 426, { error: "transport_required" }, req);
            return;
        }

        if (!authorized(url, req)) {
            sendUnauthorized(res);
            return;
        }

        if (await runRoute(req, res, url)) return;

        if (req.method === "GET" || req.method === "HEAD") {
            serveStatic(req, req.method === "HEAD" ? headOnly(res) : res, url);
            return;
        }

        sendJson(res, 404, { error: "not_found" }, req);
    }

    function dropRevoked() {
        if (transportAuthEnabled()) sse.closeWhere((token) => !token || !verifyToken(token));
        dropUnauthorizedSessions(verifyToken);
    }

    return { add, handle, dropRevoked, setSseSubscribe: sse.setSseSubscribe, setSeqNow: sse.setSeqNow };
}
