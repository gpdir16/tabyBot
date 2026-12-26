export function presentedToken(url, req) {
    const headers = req?.headers || {};
    const header = headers.authorization || "";
    if (header.startsWith("Bearer ")) return header.slice(7).trim();
    const alt = headers["x-tabybot-token"];
    if (alt) return String(alt);
    const method = String(req?.method || "GET").toUpperCase();
    if (method !== "GET" && method !== "HEAD") return "";
    return url.searchParams.get("token") || "";
}

export function createAuthGate(auth = {}) {
    const config = auth || {};
    const authEnabled = typeof config.enabled === "function" ? config.enabled : () => config.enabled === true;
    const verifyToken = typeof config.verify === "function" ? config.verify : () => false;
    const publicApi = new Set(Array.isArray(config.publicPaths) ? config.publicPaths : []);

    return function authorized(url, req) {
        // PWA 셸(SW/매니페스트/아이콘)은 브라우저가 못 실으므로 공개한다.
        if (url.pathname === "/sw.js" || url.pathname === "/manifest.webmanifest" || url.pathname.startsWith("/assets/icons/")) {
            return true;
        }
        if (!authEnabled()) return true;
        const isApi = url.pathname === "/api" || url.pathname.startsWith("/api/");
        if ((req.method === "GET" || req.method === "HEAD") && !isApi) {
            return true;
        }
        if (publicApi.has(url.pathname)) return true;
        const presented = presentedToken(url, req);
        return presented ? verifyToken(presented) : false;
    };
}
