import { CODES_DIR, USER_DIR } from "../paths.js";
import { memoryFilePath, skillsDirPath } from "../path-labels.js";
import { isDockerRuntime } from "../runtime.js";

const PLACEHOLDER_RE = /\{\{([A-Z][A-Z0-9_]*)\}\}/g;

export function renderSystemPrompt(template, vars) {
    return template.replace(PLACEHOLDER_RE, (match, key) => {
        if (!Object.hasOwn(vars, key)) {
            console.warn(`tabyBot: unknown system prompt placeholder ${match}`);
            return match;
        }
        const value = vars[key];
        return value == null ? "" : String(value);
    });
}

export function buildEnvironmentPromptVars() {
    const docker = isDockerRuntime();
    const pathHint = "your workspace or any accessible absolute path";

    return {
        MEMORY_PATH: memoryFilePath(),
        SKILLS_DIR: skillsDirPath(),
        WORKSPACE_PATHS_HINT: pathHint,
        AUTONOMY_LINE: docker
            ? "- **Full container autonomy:** you may `terminal_run` from other directories (`/app`, `/tmp`, `/root`, …), install packages when needed (`apk`, `npm`, `pip`, etc.), and inspect the system."
            : "- **Full host autonomy:** you may `terminal_run` from other directories on the host, install packages when needed (`brew`, `npm`, `pip`, etc.), and inspect the system.",
    };
}

export function buildFilesystemPromptBlock() {
    const docker = isDockerRuntime();
    const lines = [
        docker ? "### Filesystem map (container, read before file/shell work)" : "### Filesystem map (development, read before file/shell work)",
        "",
        docker
            ? "You run **inside a Docker container**. Container paths are separate from the user's host machine."
            : "You run **directly on the user's machine** in development mode, not in Docker. Paths below are real host paths.",
        "",
        `| Path | Role |`,
        `|------|------|`,
        `| \`${USER_DIR}\` | User home and app data parent. Internal system files are managed through tools; you do not need to open them directly. |`,
        `| \`${CODES_DIR}\` | Shipped agent source and built-in skills (image; avoid editing). |`,
        `| \`/tmp\` | Ephemeral scratch. |`,
        "",
        "**Path handling:** `file_read` and `file_patch` accept absolute paths when a task requires them. Relative paths and `terminal_run` default to the workspace path shown in the Workspace block.",
    ];
    return lines.join("\n");
}

export function buildRuntimeInfoLine(info = {}) {
    const safe = info || {};
    const parts = [];
    if (safe.language) parts.push(`Reply language: ${safe.language}`);
    if (safe.model) parts.push(`Model: ${safe.model}`);
    if (safe.sessionKey) parts.push(`Session: ${safe.sessionKey}`);
    if (safe.agentId) parts.push(`Agent: ${safe.agentId}`);
    if (safe.channel) parts.push(`Channel: ${safe.channel}`);
    if (!parts.length) return "";
    return `- ${parts.join(" | ")}`;
}
