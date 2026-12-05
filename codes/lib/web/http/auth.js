export function presentedToken(url, req) {
    const header = req.headers.authorization || "";
    if (header.startsWith("Bearer ")) return header.slice(7).trim();
    const alt = req.headers["x-tabybot-token"];
    if (alt) return String(alt);
    return url.searchParams.get("token") || "";
}

export function createAuthGate(auth = {}) {
    const authEnabled = typeof auth.enabled === "function" ? auth.enabled : () => false;
    const verifyToken = typeof auth.verify === "function" ? auth.verify : () => false;
    const publicApi = new Set(Array.isArray(auth.publicPaths) ? auth.publicPaths : []);

    return function authorized(url, req) {
        // PWA 셸(SW/매니페스트/아이콘)은 브라우저가 못 실으므로 공개한다.
        if (url.pathname === "/sw.js" || url.pathname === "/manifest.webmanifest" || url.pathname.startsWith("/assets/icons/")) {
            return true;
        }
        if (!authEnabled()) return true;
        if ((req.method === "GET" || req.method === "HEAD") && !url.pathname.startsWith("/api/")) {
            return true;
        }
        if (publicApi.has(url.pathname)) return true;
        const presented = presentedToken(url, req);
        return presented ? verifyToken(presented) : false;
    };
}
