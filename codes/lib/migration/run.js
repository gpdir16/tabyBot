import fs from "node:fs";
import path from "node:path";
import { layoutOf } from "./layout.js";
import { detectLegacyLayout } from "./detect.js";
import { applySystemMigration, planSystemMigration } from "./migrate.js";
import { TEMPLATES_USER_DIR } from "../paths.js";
import { writeFileAtomic, writeJsonAtomic } from "../atomic-file.js";

function templateText(name, fallback) {
    try {
        return fs.readFileSync(path.join(TEMPLATES_USER_DIR, name), "utf8");
    } catch {
        return fallback;
    }
}

function ensureMigratedScaffold(L) {
    const dirs = [
        L.agentsDir,
        L.skillsDir,
        L.systemDir,
        L.configDir,
        L.secretsDir,
        L.stateDir,
        path.join(L.systemDir, "data"),
        L.sessionDir,
        L.uploadsDir,
        L.dreamsDir,
        L.backupsDir,
        L.camofoxDir,
        L.avatarsDir,
        L.tempDir,
        L.trashDir,
    ];
    for (const dir of dirs) fs.mkdirSync(dir, { recursive: true });
    if (!fs.existsSync(L.sharedMemory)) {
        writeFileAtomic(L.sharedMemory, templateText("memory.md", "# Memory\n\n"));
    }
    if (!fs.existsSync(L.settings)) {
        writeFileAtomic(
            L.settings,
            templateText(
                "settings.json",
                `${JSON.stringify({ language: "en", activeProviderProfile: "initial", providerProfiles: [{ uid: "initial", name: "OpenAI", provider: { id: "default" } }], modelPresets: [{ uid: "initial", name: "", profile: "initial", model: "", thinkingLevel: "high" }], defaultModelPreset: "initial", thinkingLevel: "high", showReplyFooter: true, updateCheckEnabled: true }, null, 2)}\n`,
            ),
        );
    }
    if (!fs.existsSync(L.mcpJson)) writeFileAtomic(L.mcpJson, templateText("mcp.json", '{\n  "servers": []\n}\n'));
    if (!fs.existsSync(L.groupsJson)) writeJsonAtomic(L.groupsJson, { groups: [] });
    if (!fs.existsSync(path.join(L.uploadsDir, "index.json"))) writeFileAtomic(path.join(L.uploadsDir, "index.json"), "{}\n");
    fs.mkdirSync(path.join(L.uploadsDir, "store"), { recursive: true });
    if (!fs.existsSync(L.agentsJson)) writeJsonAtomic(L.agentsJson, { agents: [], folders: [] });
    if (!fs.existsSync(L.todosJson)) writeJsonAtomic(L.todosJson, { items: [], suggestions: [] });

    const agentIds = new Set();
    try {
        for (const entry of fs.readdirSync(L.agentsDir, { withFileTypes: true })) {
            if (entry.isDirectory()) agentIds.add(entry.name);
        }
    } catch {
        // 목록을 못 읽으면 기본 에이전트를 만든다
    }
    try {
        const raw = JSON.parse(fs.readFileSync(L.agentsJson, "utf8"));
        for (const agent of Array.isArray(raw?.agents) ? raw.agents : []) {
            if (typeof agent?.id === "string" && agent.id) agentIds.add(agent.id);
        }
    } catch {
        // 에이전트 설정이 아직 없으면 디렉터리 목록만 쓴다
    }
    if (!agentIds.size) agentIds.add("main");
    for (const id of agentIds) {
        const dir = path.join(L.agentsDir, id);
        const mem = path.join(dir, "memory.md");
        fs.mkdirSync(path.join(dir, "work"), { recursive: true });
        if (!fs.existsSync(mem)) writeFileAtomic(mem, `# ${id} memory\n\n`);
    }
}

export function runMigration(userDir) {
    const L = layoutOf(userDir);
    const detection = detectLegacyLayout(userDir);
    if (!detection.needsMigration) return { ok: true, already: true, needsMigration: false };
    if (!detection.systemPending.length) {
        return { ok: true, already: true, needsMigration: true, systemPending: [], agentPending: detection.agentPending };
    }

    const systemPlan = planSystemMigration(userDir);
    const systemResult = applySystemMigration(userDir, systemPlan);
    ensureMigratedScaffold(L);
    const after = detectLegacyLayout(userDir);
    const log = {
        at: new Date().toISOString(),
        backupRoot: systemResult.backupRoot,
        systemMoved: systemResult.moved,
        invalidSettings: systemResult.invalidSettings,
    };
    writeJsonAtomic(`${L.stateDir}/migration-log.json`, log, { mode: 0o600 });
    return {
        ok: true,
        ...log,
        needsMigration: after.needsMigration,
        systemPending: after.systemPending,
        agentPending: after.agentPending,
    };
}
