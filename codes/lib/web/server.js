import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { CODES_DIR, USER_DIR, WEB_AUTH_PATH } from "../paths.js";
import { detectLegacyLayout, legacyAuthFile } from "../migration/detect.js";
import { isDockerRuntime } from "../runtime.js";
import { isConfigReady, getConfigIssue } from "../onboarding.js";
import { recoverInterruptedTurns } from "./turns.js";
import { memberSessionsForRecovery } from "./group-turns.js";
import { subscribe, currentSeq } from "./bus.js";
import * as accountAuth from "./auth.js";
import { createRouter, setSecurityHeaders } from "./http.js";
import { registerComputerRoutes, initComputerWs, handleComputerUpgrade, dropRevokedComputerConns } from "./computer.js";
import { registerAccountRoutes } from "./routes/account.js";
import { ensureNewUserLayout } from "../bootstrap.js";
import { registerMigrationRoutes } from "./routes/migration.js";
import { getAgentMigrationErrors, getRunningAgentMigrationIds } from "../migration/agent-tasks.js";
import { registerChatRoutes } from "./routes/chat.js";
import { pruneStaleSubs } from "./push.js";
import { registerLibraryRoutes } from "./routes/library.js";
import { registerSecretsRoutes } from "./routes/secrets.js";
import { registerAgentsRoutes } from "./routes/agents.js";
import { registerSettingsRoutes } from "./routes/settings.js";
import { registerTodosRoutes } from "./routes/todos.js";
import { registerStorageRoutes } from "./routes/storage.js";

const PUBLIC_DIR = path.join(CODES_DIR, "public");
const AUTH = {
    enabled: () => accountAuth.hasAccount(),
    verify: (token) => Boolean(accountAuth.resolveSession(token)),
    publicPaths: ["/api/account/state", "/api/account/login", "/api/account/login/2fa", "/api/account/setup"],
};
// 도커 안에서는 호스트 포트를 compose 매핑이 담당한다. TABYBOT_PORT를 컨테이너에 주입하면 매핑이 깨진다.
const PORT = isDockerRuntime() ? 8999 : Number(process.env.TABYBOT_PORT || 8999);
const HOST = process.env.TABYBOT_HOST?.trim() || "0.0.0.0";

export function isMigrationEndpoint(pathname) {
    return pathname.startsWith("/api/account/") || pathname === "/api/migration/state" || pathname === "/api/migration/apply";
}

export function startWebServer({ onMigrationComplete } = {}) {
    let migrationPending = detectLegacyLayout(USER_DIR).systemPending.length > 0;
    const isMigrationPending = () => {
        if (!migrationPending) return false;
        migrationPending = detectLegacyLayout(USER_DIR).systemPending.length > 0;
        return migrationPending;
    };
    if (migrationPending) {
        const legacyAuth = legacyAuthFile(USER_DIR);
        if (fs.existsSync(legacyAuth)) accountAuth.useAuthFile(legacyAuth);
    }
    pruneStaleSubs();
    const router = createRouter({ publicDir: PUBLIC_DIR, auth: AUTH });
    router.setSseSubscribe(subscribe);
    router.setSeqNow(currentSeq);

    registerAccountRoutes(router);
    registerMigrationRoutes(router, {
        getRunning: () => getRunningAgentMigrationIds(USER_DIR),
        getErrors: () => getAgentMigrationErrors(USER_DIR),
        getConfigIssue: () => getConfigIssue(),
        onApplied: async () => {
            accountAuth.useAuthFile(WEB_AUTH_PATH);
            ensureNewUserLayout();
            pruneStaleSubs();
            await onMigrationComplete?.();
        },
    });
    registerChatRoutes(router);
    registerLibraryRoutes(router);
    registerSecretsRoutes(router);
    registerSettingsRoutes(router);
    registerAgentsRoutes(router);
    registerTodosRoutes(router);
    registerStorageRoutes(router);
    registerComputerRoutes(router);

    const server = http.createServer((req, res) => {
        setSecurityHeaders(res);
        const url = new URL(req.url || "/", "http://localhost");
        const pending = isMigrationPending();
        if (pending && url.pathname.startsWith("/api/") && !isMigrationEndpoint(url.pathname)) {
            res.writeHead(503, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
            res.end(JSON.stringify({ error: "migration_required" }));
            return;
        }
        router.handle(req, res);
    });
    initComputerWs(AUTH);
    accountAuth.onSessionsRevoked(() => {
        router.dropRevoked();
        dropRevokedComputerConns();
    });
    server.on("upgrade", (req, socket, head) => {
        if (isMigrationPending()) {
            socket.destroy();
            return;
        }
        try {
            handleComputerUpgrade(req, socket, head);
        } catch {
            socket.destroy();
        }
    });
    server.listen(PORT, HOST, () => {
        console.log(`tabyBot: web UI ready at http://${HOST}:${PORT}${accountAuth.hasAccount() ? " (account required)" : ""}`);
        if (!isMigrationPending() && isConfigReady()) {
            recoverInterruptedTurns({ memberSessions: memberSessionsForRecovery() });
        }
    });
    return server;
}
