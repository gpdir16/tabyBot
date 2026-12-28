import fs from "node:fs";
import { fileURLToPath } from "node:url";
import "./lib/process-timezone.js";
import { ensureUserDir } from "./lib/bootstrap.js";
import { USER_DIR } from "./lib/paths.js";
import { runMigration } from "./lib/migration/run.js";
import { initTools, shutdownTools } from "./lib/agent/tool-registry.js";
import { startWebServer } from "./lib/web/server.js";
import { setTodoJobHandler, setProactiveHandler } from "./lib/web/turns.js";
import { dispatchAgentMigrationTasks } from "./lib/migration/agent-tasks.js";
import { startTodoScheduler } from "./lib/todos/scheduler.js";
import { startUpdateScheduler } from "./lib/update/scheduler.js";
import { startDreamingScheduler } from "./lib/dreaming/scheduler.js";
import { startProactiveScheduler } from "./lib/proactive.js";
import { startIdleCompaction } from "./lib/agent/idle-compaction.js";
import { assertSupportedRuntime, isDockerRuntime } from "./lib/runtime.js";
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

let runtimePromise = null;

function startRuntime() {
    if (!runtimePromise) {
        runtimePromise = (async () => {
            prepareAllProfiles();
            deleteOnceSecrets();
            await initTools();
            startSharedDisplay();
            setTodoJobHandler();
            setProactiveHandler();
            startTodoScheduler();
            startUpdateScheduler();
            startDreamingScheduler();
            startProactiveScheduler();
            startIdleCompaction();
        })().catch((err) => {
            runtimePromise = null;
            throw err;
        });
    }
    return runtimePromise;
}

async function onMigrationApplied() {
    await startRuntime();
    dispatchAgentMigrationTasks();
}

export async function main() {
    assertSupportedRuntime();
    process.on("SIGINT", shutdown);
    process.on("SIGTERM", shutdown);
    const boot = ensureUserDir();
    if (boot.mode === "migration") {
        try {
            runMigration(USER_DIR);
        } catch (err) {
            console.error("tabyBot: system migration failed:", err?.message || err);
            startWebServer({ onMigrationComplete: onMigrationApplied });
            return;
        }
    }
    await startRuntime();
    startWebServer({ onMigrationComplete: onMigrationApplied });
}

function isEntryPoint() {
    if (!process.argv[1]) return false;
    try {
        return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
    } catch {
        return false;
    }
}

if (isEntryPoint()) {
    main().catch((err) => {
        console.error(err);
        process.exit(1);
    });
}
