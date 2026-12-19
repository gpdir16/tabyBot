import fs from "node:fs";
import path from "node:path";
import { TEMPLATES_USER_DIR, USER_DIR } from "./paths.js";
import { layoutOf } from "./migration/layout.js";
import { writeFileAtomic, writeJsonAtomic } from "./atomic-file.js";
import { listAgents } from "./agents-store.js";
import { detectLegacyLayout } from "./migration/detect.js";

function templateFile(name, fallback) {
    const file = path.join(TEMPLATES_USER_DIR, name);
    try {
        return fs.readFileSync(file, "utf8");
    } catch {
        return fallback;
    }
}

function ensureFile(filePath, content) {
    if (fs.existsSync(filePath)) return;
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    writeFileAtomic(filePath, content);
}

function ensureAgent(L, id) {
    const dir = path.join(L.agentsDir, id);
    fs.mkdirSync(path.join(dir, "work"), { recursive: true });
    ensureFile(path.join(dir, "memory.md"), `# ${id} memory\n\n`);
}

export function ensureNewUserLayout(userDir = USER_DIR, { listAgents: listAgentsFn = listAgents } = {}) {
    const L = layoutOf(userDir);
    const dirs = [
        L.agentsDir,
        L.skillsDir,
        L.systemDir,
        L.configDir,
        L.secretsDir,
        L.stateDir,
        path.dirname(L.todosJson),
        L.sessionDir,
        L.uploadsDir,
        path.join(L.uploadsDir, "store"),
        L.dreamsDir,
        L.backupsDir,
        L.camofoxDir,
        L.avatarsDir,
        L.tempDir,
        L.trashDir,
    ];
    for (const dir of dirs) fs.mkdirSync(dir, { recursive: true });

    ensureFile(L.sharedMemory, templateFile("memory.md", "# Memory\n\n"));
    ensureFile(
        L.settings,
        templateFile(
            "settings.json",
            `${JSON.stringify({ language: "en", activeProviderProfile: "initial", providerProfiles: [{ uid: "initial", name: "OpenAI", provider: { id: "default" } }], modelPresets: [{ uid: "initial", name: "", profile: "initial", model: "", thinkingLevel: "high" }], defaultModelPreset: "initial", thinkingLevel: "high", showReplyFooter: true, updateCheckEnabled: true }, null, 2)}\n`,
        ),
    );
    ensureFile(L.mcpJson, templateFile("mcp.json", '{\n  "servers": []\n}\n'));
    ensureFile(L.groupsJson, '{\n  "groups": []\n}\n');
    ensureFile(path.join(L.uploadsDir, "index.json"), "{}\n");
    if (!fs.existsSync(L.todosJson)) {
        writeJsonAtomic(L.todosJson, { items: [], suggestions: [] });
    }

    const agents = listAgentsFn();
    for (const agent of agents) ensureAgent(L, agent.id);
    if (!agents.length) ensureAgent(L, "main");
}

export function ensureUserDir(userDir = USER_DIR, deps = {}) {
    const detection = detectLegacyLayout(userDir);
    if (detection.needsMigration) return { mode: "migration", detection };
    ensureNewUserLayout(userDir, deps);
    return { mode: "ready" };
}
