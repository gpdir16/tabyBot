import { CODES_DIR, MCP_CONFIG_PATH, SHARED_MEMORY_PATH, SKILLS_DIR, SKILLS_SYSTEM_DIR, TODOS_PATH, USER_DIR } from "./paths.js";
import { isDockerRuntime } from "./runtime.js";

export function memoryFilePath() {
    return SHARED_MEMORY_PATH;
}

export function mcpConfigPath() {
    return MCP_CONFIG_PATH;
}

export function skillsDirPath() {
    return SKILLS_DIR;
}

function todosFilePath() {
    return TODOS_PATH;
}

export function terminalRunDescription() {
    const runtime = isDockerRuntime() ? "Run a shell command inside the Docker container." : "Run a shell command on the host machine.";
    return `${runtime} Default cwd is this agent's workspace (see the Workspace block).`;
}

export function terminalCwdParamDescription() {
    return "Working directory (default: this agent's workspace)";
}

export function fileReadDescription() {
    return "Read a text file, or look at an image file (png/jpg/webp/gif, e.g. a screenshot): the image itself is shown to you. Absolute paths are allowed; relative paths resolve to this agent's workspace. Optional line range; output capped below 50% of remaining context.";
}

export function filePatchDescription() {
    return "Patch a text file (unified diff). Absolute paths are allowed; relative paths resolve to this agent's workspace. Call file_read on the same path in this turn first; disk must still match that read. Hunks are placed by their context and removed lines, which must match the file exactly (leave out file_read's \"N|\" line-number prefixes); the @@ line numbers only break ties. Include 2-3 unchanged lines around each change.";
}

export function filePathParamDescription() {
    return "Required. Absolute filesystem path, or a path relative to this agent's workspace";
}

export function sendFileDescription() {
    return "Deliver a file to the user as a downloadable attachment in the web client. Default is this agent's workspace. Optional caption is shown with the attachment. Max 1 GB per file: check the size first and split or compress anything larger.";
}

export function mcpConfigEditHint(serverName) {
    return `MCP server not connected: ${serverName}. Check or update it with the mcp tools; it loads on the next message.`;
}

function buildSkillContentVars() {
    return {
        USER_DIR,
        CODES_DIR,
        SKILLS_DIR,
        SYSTEM_SKILLS_DIR: SKILLS_SYSTEM_DIR,
        MEMORY_PATH: memoryFilePath(),
        MCP_CONFIG_PATH: mcpConfigPath(),
        SCHEDULING_PATH: todosFilePath(),
    };
}

let cachedSkillContentVars = null;

function skillContentVars() {
    if (!cachedSkillContentVars) cachedSkillContentVars = buildSkillContentVars();
    return cachedSkillContentVars;
}

export function renderSkillContent(text) {
    if (typeof text !== "string" || !text) return text;
    const vars = skillContentVars();
    return text.replace(/\{\{([A-Z][A-Z0-9_]*)\}\}/g, (match, key) => {
        if (!Object.hasOwn(vars, key)) return match;
        return String(vars[key]);
    });
}
