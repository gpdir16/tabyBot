import { fileToolDefinitions, executeFileRead, executeFilePatch } from "../tools/file.js";
import { configToolDefinitions, executeConfigTool } from "../tools/config-tool.js";
import { skillsToolDefinitions, executeSkillsTool } from "../tools/skills.js";
import { terminalToolDefinitions, executeTerminalTool } from "../tools/terminal.js";
import { todoToolDefinitions, executeTodoTool } from "../tools/todo-tool.js";
import { stopTodoScheduler } from "../todos/scheduler.js";
import { sendFileToolDefinitions, executeSendFileTool } from "../tools/send-file-tool.js";
import { requestFileToolDefinitions, executeRequestFileTool } from "../tools/request-file-tool.js";
import { userAskToolDefinitions, executeUserAskTool } from "../tools/user-ask-tool.js";
import { secretToolDefinitions, executeSecretDelete, executeSecretRename, executeSecretRequest } from "../tools/secret-tool.js";
import { prepareToolSecrets, redactDeep, redactText } from "../secrets/vault.js";
import { userSayToolDefinitions, executeUserSayTool } from "../tools/user-say-tool.js";
import { progressToolDefinitions, executeProgressTool } from "../tools/progress-tool.js";
import { vizToolDefinitions, executeVizTool } from "../tools/visualization.js";
import { xvfbGuiToolDefinitions, executeXvfbGuiTool } from "../tools/xvfb-gui.js";
import { browserToolDefinitions, BROWSER_TOOL_NAMES, executeBrowserTool } from "../tools/browser.js";
import { withTerminalChallengeHint } from "../tools/browser-click.js";
import { colleagueToolDefinitions, consultAgentToolDefinitions, executeAskColleague, executeConsultAgent } from "../tools/consult-agent.js";
import { sessionSearchToolDefinitions, executeSessionSearchTool } from "../tools/session-search.js";
import { mcpToolDefinitions, executeMcpTool } from "../tools/mcp-tool.js";
import { listAgents } from "../agents-store.js";
import { getDynamicMcpToolDefinitions, invokeMcpTool, syncMcpServers, disconnectMcpServers } from "../mcp/servers.js";
import { stopUpdateScheduler } from "../update/scheduler.js";
import { stopDreamingScheduler } from "../dreaming/scheduler.js";
import { stopProactiveScheduler } from "../proactive.js";
import { sanitizeTextForLlm } from "../llm/sanitize-messages.js";
import { isDockerRuntime } from "../runtime.js";

export function initTools() {
    void syncMcpServers();
}

export async function shutdownTools() {
    stopTodoScheduler();
    stopUpdateScheduler();
    stopDreamingScheduler();
    stopProactiveScheduler();
    await disconnectMcpServers();
}

const CONSULT_HIDDEN_TOOLS = new Set(["user_say", "user_ask", "report_progress", "secret_request"]);

export function toolDefinitionsForContext(definitions, { consult = false } = {}) {
    if (!consult) return definitions;
    return [...definitions.filter((definition) => !CONSULT_HIDDEN_TOOLS.has(definition.function?.name)), ...colleagueToolDefinitions];
}

export async function getAllToolDefinitions({ consult = false } = {}) {
    await syncMcpServers();
    const definitions = [
        ...fileToolDefinitions,
        ...configToolDefinitions,
        ...skillsToolDefinitions,
        ...todoToolDefinitions,
        ...terminalToolDefinitions,
        ...sendFileToolDefinitions,
        ...requestFileToolDefinitions,
        ...userAskToolDefinitions,
        ...secretToolDefinitions,
        ...userSayToolDefinitions,
        ...progressToolDefinitions,
        ...sessionSearchToolDefinitions,
        ...mcpToolDefinitions,
        ...(listAgents().length ? consultAgentToolDefinitions : []),
        ...vizToolDefinitions,
        ...(isDockerRuntime() ? xvfbGuiToolDefinitions : []),
        ...browserToolDefinitions,
        ...getDynamicMcpToolDefinitions(),
    ];
    return toolDefinitionsForContext(definitions, { consult });
}

export async function executeTool(name, args, ctx = {}) {
    try {
        const prepared = prepareToolSecrets(name, args);
        if (prepared.error) return { error: prepared.error };
        const result = await runTool(name, prepared.args, prepared.env ? { ...ctx, secretEnv: prepared.env } : ctx);
        return redactDeep(result);
    } catch (err) {
        return { error: redactText(err?.message || String(err)) };
    }
}

async function runTool(name, args, ctx) {
    if (name === "file_read") return await executeFileRead(args, ctx);
    if (name === "file_patch") return await executeFilePatch(args, ctx);
    if (name === "config_set") return await executeConfigTool(name, args);
    if (name.startsWith("skills_")) return await executeSkillsTool(name, args);
    if (name.startsWith("todo_")) return await executeTodoTool(name, args, ctx);
    if (name === "terminal_run" || name === "bg_status" || name === "bg_list" || name === "bg_kill") {
        const result = await executeTerminalTool(name, args, ctx);
        return isDockerRuntime() ? withTerminalChallengeHint(args, result) : result;
    }
    if (name === "send_file") return await executeSendFileTool(name, args, ctx);
    if (name === "request_file") return await executeRequestFileTool(name, args, ctx);
    if (name === "user_ask") return await executeUserAskTool(name, args, ctx);
    if (name === "secret_request") return await executeSecretRequest(name, args, ctx);
    if (name === "secret_delete") return await executeSecretDelete(name, args, ctx);
    if (name === "secret_rename") return await executeSecretRename(name, args, ctx);
    if (name === "user_say") return await executeUserSayTool(args, ctx);
    if (name === "report_progress") return await executeProgressTool(args, ctx);
    if (name === "consult_agent") return await executeConsultAgent(name, args, ctx);
    if (name === "ask_colleague") return await executeAskColleague(name, args, ctx);
    if (name === "session_search" || name === "session_read") return await executeSessionSearchTool(name, args, ctx);
    if (name === "mcp_list" || name === "mcp_add" || name === "mcp_update" || name === "mcp_remove") return await executeMcpTool(name, args);
    if (name === "viz_create") return await executeVizTool(name, args, ctx);
    if (name.startsWith("mcp__")) return await invokeMcpTool(name, args, ctx);
    if (name === "xvfb_gui") return await executeXvfbGuiTool(name, args, ctx);
    if (BROWSER_TOOL_NAMES.has(name)) return await executeBrowserTool(name, args, ctx);
    return { error: `Unknown tool: ${name}` };
}

export function toolResultContent(result) {
    if (result && typeof result === "object" && result.__image) {
        const { __image, ...stripped } = result;
        return sanitizeTextForLlm(JSON.stringify(stripped) ?? "");
    }
    return sanitizeTextForLlm(JSON.stringify(result) ?? "");
}
