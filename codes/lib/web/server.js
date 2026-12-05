import http from "node:http";
import path from "node:path";
import { CODES_DIR } from "../paths.js";
import { isDockerRuntime } from "../runtime.js";
import { isConfigReady } from "../onboarding.js";
import { recoverInterruptedTurns } from "./turns.js";
import { memberSessionsForRecovery } from "./group-turns.js";
import { subscribe, currentSeq } from "./bus.js";
import * as accountAuth from "./auth.js";
import { createRouter } from "./http.js";
import { registerComputerRoutes, initComputerWs, handleComputerUpgrade, dropRevokedComputerConns } from "./computer.js";
import { registerAccountRoutes } from "./routes/account.js";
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

export function startWebServer() {
    pruneStaleSubs();
    const router = createRouter({ publicDir: PUBLIC_DIR, auth: AUTH });
    router.setSseSubscribe(subscribe);
    router.setSeqNow(currentSeq);

    registerAccountRoutes(router);
    registerChatRoutes(router);
    registerLibraryRoutes(router);
    registerSecretsRoutes(router);
    registerSettingsRoutes(router);
    registerAgentsRoutes(router);
    registerTodosRoutes(router);
    registerStorageRoutes(router);
    registerComputerRoutes(router);

    const server = http.createServer((req, res) => router.handle(req, res));
    initComputerWs(AUTH);
    accountAuth.onSessionsRevoked(() => {
        router.dropRevoked();
        dropRevokedComputerConns();
    });
    server.on("upgrade", (req, socket, head) => {
        try {
            handleComputerUpgrade(req, socket, head);
        } catch {
            socket.destroy();
        }
    });
    server.listen(PORT, HOST, () => {
        console.log(`tabyBot: web UI ready at http://${HOST}:${PORT}${accountAuth.hasAccount() ? " (account required)" : ""}`);
        if (isConfigReady()) recoverInterruptedTurns({ memberSessions: memberSessionsForRecovery() });
    });
    return server;
}
