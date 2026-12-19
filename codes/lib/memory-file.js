import fs from "node:fs";
import path from "node:path";
import { SHARED_MEMORY_PATH, TEMPLATES_USER_DIR } from "./paths.js";
import { writeFileAtomic } from "./atomic-file.js";
import { agentMemoryPath, ensureAgentMemory } from "./agents-store.js";

const MEMORY_PATH = SHARED_MEMORY_PATH;
const MEMORY_TEMPLATE_PATH = path.join(TEMPLATES_USER_DIR, "memory.md");

function defaultMemoryContent() {
    if (fs.existsSync(MEMORY_TEMPLATE_PATH)) {
        return fs.readFileSync(MEMORY_TEMPLATE_PATH, "utf8");
    }
    return "# Memory\n\n";
}

function ensureMemoryFile() {
    if (!fs.existsSync(MEMORY_PATH)) {
        fs.mkdirSync(path.dirname(MEMORY_PATH), { recursive: true });
        writeFileAtomic(MEMORY_PATH, defaultMemoryContent());
    }
}

export function readMemoryFile() {
    ensureMemoryFile();
    return fs.readFileSync(MEMORY_PATH, "utf8");
}

export function readAgentMemoryFile(agentId) {
    if (!agentId) return "";
    const file = ensureAgentMemory(agentId);
    return fs.readFileSync(file, "utf8");
}

export function agentMemoryFilePath(agentId) {
    if (!agentId) return "";
    return agentMemoryPath(agentId);
}
