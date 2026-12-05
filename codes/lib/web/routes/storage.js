import { clearBrowserStorage, storageSummary } from "../storage.js";

export function registerStorageRoutes(router) {
    router.add("GET", "/api/storage/data", async (ctx) => {
        ctx.json200(await storageSummary());
    });

    router.add("POST", "/api/storage/clear", async (ctx) => {
        const body = await ctx.json().catch(() => ({}));
        const r = await clearBrowserStorage(String(body?.target || ""));
        if (r.error) return ctx.json400(r.error);
        ctx.json200(r);
    });
}
