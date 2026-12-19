import fs from "node:fs";
import path from "node:path";
import { layoutOf } from "./layout.js";
import { legacyAgentTodosPlan } from "./legacy-todos.js";

function exists(filePath) {
    try {
        fs.lstatSync(filePath);
        return true;
    } catch {
        return false;
    }
}

function isDir(filePath) {
    try {
        return fs.lstatSync(filePath).isDirectory();
    } catch {
        return false;
    }
}

function isFile(filePath) {
    try {
        return fs.lstatSync(filePath).isFile();
    } catch {
        return false;
    }
}

const LEGACY_ROOT_FILES = [
    "config.json",
    "agents.json",
    "groups.json",
    "mcp.json",
    "secrets.json",
    ".secret-key",
    "auth.json",
    "codex-auth.json",
    "grok-auth.json",
    "github-copilot-auth.json",
    "notices.json",
    "todos.json",
    "scheduling.json",
    "approved.json",
    "memory.md",
    "usage-log.json",
    "cache-keepalive.json",
    "proactive-state.json",
];

const LEGACY_ROOT_DIRS = ["session", "temp", "uploads", "camofox", "dreams", "avatars", "work", "memory"];

export function legacyAuthFile(userDir) {
    return path.join(userDir, "auth.json");
}

function listAgentIds(L) {
    if (!isDir(L.agentsDir)) return [];
    return fs
        .readdirSync(L.agentsDir, { withFileTypes: true })
        .filter((e) => e.isDirectory() && !e.name.startsWith("."))
        .map((e) => e.name)
        .sort();
}

function mainAgentId(L) {
    const ids = listAgentIds(L);
    if (ids.includes("main")) return "main";
    return ids[0] || "main";
}

export function agentMigrationPlanFor(userDir) {
    const L = layoutOf(userDir);
    const legacyTodos = new Set(legacyAgentTodosPlan(L).agents.map((item) => item.file));
    const tasks = new Map();
    const ensureTask = (agentId) => {
        if (!tasks.has(agentId)) {
            tasks.set(agentId, { agentId, moves: [], removeEmptyDirs: [], createMemory: false, createWork: false });
        }
        return tasks.get(agentId);
    };

    for (const agentId of listAgentIds(L)) {
        const dir = path.join(L.agentsDir, agentId);
        const entries = fs
            .readdirSync(dir, { withFileTypes: true })
            .filter((e) => e.name !== "memory.md" && e.name !== "work")
            .sort((a, b) => a.name.localeCompare(b.name));
        const task = ensureTask(agentId);
        const work = path.join(dir, "work");
        if (!isFile(path.join(dir, "memory.md"))) task.createMemory = true;
        if (!isDir(work)) task.createWork = true;
        for (const entry of entries) {
            const src = path.join(dir, entry.name);
            if (legacyTodos.has(src)) continue;
            if (entry.name === "memory" && entry.isDirectory()) {
                for (const child of fs.readdirSync(src).sort()) {
                    task.moves.push({ id: `${agentId}/memory/${child}`, from: path.join(src, child), to: path.join(work, child) });
                }
                task.removeEmptyDirs.push(src);
            } else {
                task.moves.push({ id: `${agentId}/${entry.name}`, from: src, to: path.join(work, entry.name) });
            }
        }
    }

    const mainId = mainAgentId(L);
    const mainTask = ensureTask(mainId);
    const mainWork = path.join(L.agentsDir, mainId, "work");
    for (const name of ["work", "memory"]) {
        const srcRoot = path.join(L.userDir, name);
        if (!exists(srcRoot)) continue;
        if (isDir(srcRoot)) {
            for (const child of fs.readdirSync(srcRoot).sort()) {
                mainTask.moves.push({ id: `user/${name}/${child}`, from: path.join(srcRoot, child), to: path.join(mainWork, child) });
            }
            mainTask.removeEmptyDirs.push(srcRoot);
        } else {
            mainTask.moves.push({ id: `user/${name}`, from: srcRoot, to: path.join(mainWork, name) });
        }
    }

    return [...tasks.values()].filter((task) => task.moves.length || task.createMemory || task.createWork);
}

export function detectLegacyLayout(userDir) {
    const L = layoutOf(userDir);
    const systemPending = [];

    for (const name of LEGACY_ROOT_FILES) {
        if (exists(path.join(userDir, name))) systemPending.push(name);
    }
    for (const name of ["cache-keepalive.json", "proactive-state.json", "usage-log.json"]) {
        if (!systemPending.includes(name) && (exists(path.join(userDir, name)) || exists(path.join(L.systemDir, name)))) {
            systemPending.push(name);
        }
    }
    const pushSources = [path.join(userDir, "web-push"), path.join(L.systemDir, "web-push")];
    if (pushSources.some(exists)) systemPending.push("web-push");
    if (exists(path.join(L.dreamsDir, "backups"))) systemPending.push("dreams/backups");
    if (legacyAgentTodosPlan(L).agents.length && !systemPending.includes("todos.json")) systemPending.push("todos.json");
    for (const name of LEGACY_ROOT_DIRS) {
        if (name === "work" || name === "memory") continue;
        if (!systemPending.includes(name) && exists(path.join(userDir, name))) systemPending.push(name);
    }
    if (exists(path.join(userDir, ".agents"))) systemPending.push(".agents");
    for (const name of ["scheduling.json", "approved.json"]) {
        if (!systemPending.includes(name) && exists(path.join(userDir, name))) systemPending.push(name);
    }
    const systemIds = [...new Set(systemPending)];

    const agentTasks = agentMigrationPlanFor(userDir);
    const agentPending = agentTasks
        .filter((task) => task.moves.length > 0 || task.createMemory || task.createWork)
        .map((task) => ({
            agentId: task.agentId,
            entries: [
                ...task.moves.map((m) => m.id),
                ...(task.createMemory ? [`${task.agentId}/memory.md`] : []),
                ...(task.createWork ? [`${task.agentId}/work`] : []),
            ],
        }));

    return {
        needsMigration: systemIds.length > 0 || agentPending.length > 0,
        systemPending: systemIds,
        agentPending,
    };
}
