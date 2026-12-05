import "./lib/process-timezone.js";
import { ensureUserDir } from "./lib/bootstrap.js";
import { initTools, shutdownTools } from "./lib/agent/tool-registry.js";
import { startWebServer } from "./lib/web/server.js";
import { setTodoJobHandler, setProactiveHandler } from "./lib/web/turns.js";
import { startTodoScheduler } from "./lib/todos/scheduler.js";
import { startUpdateScheduler } from "./lib/update/scheduler.js";
import { startDreamingScheduler } from "./lib/dreaming/scheduler.js";
import { startProactiveScheduler } from "./lib/proactive.js";
import { startIdleCompaction } from "./lib/agent/idle-compaction.js";
import { isDockerRuntime } from "./lib/runtime.js";
import { ensureSession, DISPLAY } from "./lib/computer/display.js";
import { prepareAllProfiles, shutdownComputer } from "./lib/web/computer.js";
import { deleteOnceSecrets } from "./lib/secrets/store.js";
import { flushUsageLog } from "./lib/llm/usage-log.js";

process.on("unhandledRejection", (err) => {
    console.error("tabyBot: unhandled rejection (서버는 계속 돕니다):", err?.stack || err);
});

async function shutdown() {
    shutdownComputer();
    flushUsageLog();
    await shutdownTools();
    process.exit(0);
}

function startSharedDisplay() {
    if (!isDockerRuntime()) return;
    if (!process.env.DISPLAY) process.env.DISPLAY = `:${DISPLAY}`;
    ensureSession()
        .then((r) => {
            if (r?.sess) process.env.DISPLAY = `:${r.sess.display}`;
            else if (r?.error) console.warn(`tabyBot: shared display unavailable: ${r.error}`);
        })
        .catch((err) => console.warn(`tabyBot: shared display setup failed: ${err?.message || err}`));
}

async function main() {
    ensureUserDir();
    prepareAllProfiles();
    deleteOnceSecrets();
    await initTools();

    process.on("SIGINT", shutdown);
    process.on("SIGTERM", shutdown);

    startWebServer();
    startSharedDisplay();
    setTodoJobHandler();
    setProactiveHandler();
    startTodoScheduler();
    startUpdateScheduler();
    startDreamingScheduler();
    startProactiveScheduler();
    startIdleCompaction();
}

main().catch((err) => {
    console.error(err);
    process.exit(1);
});
