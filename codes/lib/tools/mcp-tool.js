import { loadAgentConfig, loadMcpConfig } from "../config-loader.js";
import { addMcpServer, mcpPayload, removeMcpServer, updateMcpServer } from "../mcp/config-ops.js";

const serverShape = {
    type: "object",
    description: "MCP server fields. env values become environment variables; use a string or null to delete a key.",
    properties: {
        name: { type: "string", description: "Unique server name" },
        command: { type: "string", description: "Executable to launch" },
        args: { type: "array", items: { type: "string" }, description: "Command arguments" },
        env: { type: "object", additionalProperties: { type: ["string", "null"] }, description: "Environment variables" },
    },
};

export const mcpToolDefinitions = [
    {
        type: "function",
        function: {
            name: "mcp_list",
            description:
                "List configured MCP servers and whether each is connected. Environment variable values are hidden; only their key names are shown.",
            parameters: { type: "object", properties: {} },
        },
    },
    {
        type: "function",
        function: {
            name: "mcp_add",
            description:
                "Add an MCP server. It loads on the next message. Do not store secrets directly; use {{secret:ID}} placeholders in env values.",
            parameters: {
                type: "object",
                properties: serverShape.properties,
                required: ["name", "command"],
            },
        },
    },
    {
        type: "function",
        function: {
            name: "mcp_update",
            description: "Update an existing MCP server by name. Omitted fields stay as they are; env keys set to null are removed.",
            parameters: {
                type: "object",
                properties: serverShape.properties,
                required: ["name"],
            },
        },
    },
    {
        type: "function",
        function: {
            name: "mcp_remove",
            description: "Remove an MCP server by name.",
            parameters: {
                type: "object",
                properties: {
                    name: { type: "string", description: "Server name to remove" },
                },
                required: ["name"],
            },
        },
    },
];

export function executeMcpTool(name, args) {
    if ((name === "mcp_add" || name === "mcp_update") && loadAgentConfig().terminalEnabled === false) {
        return { error: "terminal_disabled" };
    }
    const conf = loadMcpConfig();
    if (!Array.isArray(conf.servers)) conf.servers = [];
    let result;
    if (name === "mcp_list") result = { ok: true };
    else if (name === "mcp_add") result = addMcpServer(args, conf);
    else if (name === "mcp_update") result = updateMcpServer(String(args?.name || ""), args, conf);
    else if (name === "mcp_remove") result = removeMcpServer(String(args?.name || ""), conf);
    else return { error: `Unknown MCP tool: ${name}` };
    if (result.error) return { error: result.error };
    return { ...result, ...mcpPayload() };
}
