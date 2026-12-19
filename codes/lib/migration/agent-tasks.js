import path from "node:path";
import { listAgents } from "../agents-store.js";
import { scheduleWork } from "../agent-queue.js";
import { USER_DIR } from "../paths.js";
import { ensureConversation } from "../web/conversations.js";
import { runTurn } from "../web/turns.js";
import { agentMigrationPlanFor, detectLegacyLayout } from "./detect.js";
import { layoutOf } from "./layout.js";

const running = new Set();
const errors = new Map();

function runningKey(userDir, agentId) {
    return `${path.resolve(userDir)}\0${agentId}`;
}

export function getRunningAgentMigrationIds(userDir = USER_DIR) {
    const prefix = `${path.resolve(userDir)}\0`;
    return [...running].filter((key) => key.startsWith(prefix)).map((key) => key.slice(prefix.length));
}

export function getAgentMigrationErrors(userDir = USER_DIR) {
    const prefix = `${path.resolve(userDir)}\0`;
    const pending = new Set(detectLegacyLayout(userDir).agentPending.map((item) => item.agentId));
    return [...errors.entries()].filter(([key]) => key.startsWith(prefix) && pending.has(key.slice(prefix.length))).map(([, value]) => value);
}

export function buildAgentMigrationPrompt({ userDir, agentId, mainAgentId }) {
    const L = layoutOf(userDir);
    const ownDir = path.join(L.agentsDir, agentId);
    const ownWork = path.join(ownDir, "work");
    const ownMemory = path.join(ownDir, "memory.md");
    const isMain = agentId === mainAgentId;
    const lines = [
        "System request: migrate this agent's workspace to the new file layout. This is not a user message. Do it now with your tools and do not ask the user questions.",
        "",
        `Move the remaining legacy files and folders in \`${ownDir}\` into \`${ownWork}\`, including old \`memory/\` contents. Create \`${ownWork}\` and \`${ownMemory}\` if they are missing. Do not overwrite existing files; if a destination exists, leave both unchanged and report it. Remove old directories only when they are empty.`,
    ];
    if (isMain) {
        lines.push(
            `As the main agent, also move files from \`${userDir}/work\` and \`${userDir}/memory\` into \`${ownWork}\`. Update old path references in \`${L.sharedMemory}\` and \`${L.skillsDir}\` to the new locations, including other agents' old \`memory/\` and \`scripts/\` paths.`,
        );
    }
    lines.push(
        `Update path references in \`${ownMemory}\` to the new locations, organize loose files in \`${ownWork}\` into topic folders, and replace old upload path references with instructions to use \`request_file\`.`,
        "",
        isMain
            ? `Only modify files inside \`${ownDir}\`, \`${path.join(userDir, "work")}\`, \`${path.join(userDir, "memory")}\`, the shared memory file, and user skills. Do not touch other agents' folders or anything under \`system/\`.`
            : `Only modify files inside \`${ownDir}\`. Do not touch other agents' folders or anything under \`system/\`.`,
        "Reply with a short summary of what you moved and any conflicts.",
    );
    return lines.join("\n");
}

export function dispatchAgentMigrationTasks({ userDir = USER_DIR, agents = listAgents() } = {}) {
    const plan = agentMigrationPlanFor(userDir);
    const pending = plan.filter((task) => task.moves.length > 0 || task.createMemory || task.createWork);
    if (!pending.length) return { dispatched: [] };
    const mainAgentId = agents.some((agent) => agent.id === "main") ? "main" : agents[0]?.id || "main";

    const dispatched = [];
    for (const task of pending) {
        const key = runningKey(userDir, task.agentId);
        if (running.has(key)) continue;
        const agent = agents.find((item) => item.id === task.agentId);
        const sessionKey = agent?.uuid || task.agentId;
        const prompt = buildAgentMigrationPrompt({
            userDir,
            agentId: task.agentId,
            mainAgentId,
        });
        running.add(key);
        errors.delete(key);
        dispatched.push(task.agentId);
        void scheduleWork(
            "migration",
            () => {
                try {
                    ensureConversation(sessionKey);
                } catch {
                    // 대화 기록이 없어도 작업은 진행한다
                }
                return runTurn({
                    sessionKey,
                    agentId: task.agentId,
                    userText: prompt,
                    quietEmpty: true,
                    automated: true,
                });
            },
            { sessionKey, cancellable: true },
        )
            .then((result) => {
                const stillPending = detectLegacyLayout(userDir).agentPending.some((item) => item.agentId === task.agentId);
                if (!stillPending) {
                    errors.delete(key);
                    return;
                }
                if (result?.error && result.error !== "silent" && result.error !== "stopped_by_user") {
                    errors.set(key, { agentId: task.agentId, code: result.error, detail: String(result.errorDetail || "") });
                    console.error(`tabyBot: agent migration task failed (${task.agentId}):`, result.errorDetail || result.error);
                }
            })
            .catch((err) => {
                errors.set(key, { agentId: task.agentId, code: "agent_error", detail: String(err?.message || err) });
                console.error(`tabyBot: agent migration task failed (${task.agentId}):`, err?.stack || err);
            })
            .finally(() => {
                running.delete(key);
            });
    }
    return { dispatched, needsMigration: detectLegacyLayout(userDir).needsMigration };
}
