import { createAuthGate, presentedToken } from "./http/auth.js";
import { createSse, readJsonBody, readRawBody, sendJson } from "./http/response.js";
import { createStaticServer, headOnly } from "./http/static.js";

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
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https: http:; font-src 'self'; connect-src 'self'; media-src 'self' blob:; frame-src 'self' blob: data:; object-src 'none'; base-uri 'self'; form-action 'self'; worker-src 'self' blob:; manifest-src 'self'",
    );
}

export function createRouter({ publicDir, auth = {} }) {
    const routes = [];
    const routesByMethod = new Map();
    const staticRoutes = new Map();
    const authorized = createAuthGate(auth);
    const serveStatic = createStaticServer({ publicDir });
    const sse = createSse();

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

        if (!authorized(url, req)) {
            sendUnauthorized(res);
            return;
        }

        const matched = staticRoutes.get(`${req.method} ${url.pathname}`);
        const candidates = matched ? [matched] : routesByMethod.get(req.method) || [];
        for (const route of candidates) {
            const match = matched ? [url.pathname] : url.pathname.match(route.regex);
            if (!match) continue;

            const params = extractParams(route, match);
            if (!params) {
                sendJson(res, 400, { error: "bad_path" }, req);
                return;
            }

            try {
                await route.handler(buildContext(req, res, url, params));
            } catch (err) {
                sendHandlerError(req, res, url, err);
            }
            return;
        }

        if (req.method === "GET" || req.method === "HEAD") {
            serveStatic(req, req.method === "HEAD" ? headOnly(res) : res, url);
            return;
        }

        sendJson(res, 404, { error: "not_found" }, req);
    }

    function dropRevoked() {
        if (typeof auth.enabled === "function" && auth.enabled()) sse.closeWhere((token) => !token || !auth.verify(token));
    }

    return { add, handle, dropRevoked, setSseSubscribe: sse.setSseSubscribe, setSeqNow: sse.setSeqNow };
}
