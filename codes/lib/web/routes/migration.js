import { USER_DIR } from "../../paths.js";
import { detectLegacyLayout } from "../../migration/detect.js";
import { runMigration } from "../../migration/run.js";
import { MigrationError } from "../../migration/migrate.js";

export function registerMigrationRoutes(
    router,
    { onApplied, userDir = USER_DIR, getRunning = () => [], getErrors = () => [], getConfigIssue = () => null } = {},
) {
    router.add("GET", "/api/migration/state", (ctx) => {
        const detection = detectLegacyLayout(userDir);
        ctx.json200({
            needsMigration: detection.needsMigration,
            system: detection.systemPending,
            agents: detection.agentPending,
            running: getRunning(),
            errors: getErrors(),
            configIssue: getConfigIssue(),
        });
    });

    router.add("POST", "/api/migration/apply", async (ctx) => {
        const detection = detectLegacyLayout(userDir);
        if (!detection.needsMigration) return ctx.json200({ ok: true, already: true, needsMigration: false });
        try {
            const result = detection.systemPending.length ? runMigration(userDir) : { ok: true, already: true, needsMigration: true };
            await onApplied?.();
            const after = detectLegacyLayout(userDir);
            ctx.json200({
                ...result,
                needsMigration: after.needsMigration,
                systemPending: after.systemPending,
                agentPending: after.agentPending,
                running: getRunning(),
                errors: getErrors(),
                configIssue: getConfigIssue(),
            });
        } catch (err) {
            if (err instanceof MigrationError) {
                return ctx.sendJson(409, { error: err.code, detail: err.message });
            }
            throw err;
        }
    });
}
