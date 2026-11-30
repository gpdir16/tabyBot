// 브라우저 데이터 정리 API: 저장공간 화면의 브라우저 절에서만 쓴다.
// 사용자가 확인을 마친 뒤에만 호출된다(되돌릴 수 없다).
import { clearBrowserStorage, storageSummary } from "../storage.js";

export function registerStorageRoutes(router) {
    router.add("GET", "/api/storage/data", async (ctx) => {
        ctx.json200(await storageSummary());
    });

    // target: tabs | downloads | profile | all
    router.add("POST", "/api/storage/clear", async (ctx) => {
        const body = await ctx.json().catch(() => ({}));
        const r = await clearBrowserStorage(String(body?.target || ""));
        if (r.error) return ctx.json400(r.error);
        ctx.json200(r);
    });
}
