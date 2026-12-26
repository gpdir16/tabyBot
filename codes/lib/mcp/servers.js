import { loadMcpConfig } from "../config-loader.js";
import { mcpConfigEditHint } from "../path-labels.js";
import { fillSecretPlaceholders } from "../secrets/vault.js";

const servers = new Map();
const failures = new Map();
let syncing = null;

const CONNECT_TIMEOUT_MS = 20_000;
const RETRY_BACKOFF_MS = 60_000;
const SERVER_NAME_RE = /^(?!.*__)[A-Za-z0-9_-]{1,64}$/;

function mcpToolName(serverName, toolName) {
    return `mcp__${serverName}__${toolName}`;
}

function parseMcpToolName(name) {
    if (!name.startsWith("mcp__")) return null;
    const rest = name.slice(5);
    const sep = rest.indexOf("__");
    if (sep < 0) return null;
    return { serverName: rest.slice(0, sep), toolName: rest.slice(sep + 2) };
}

function mcpToolToOpenAI(serverName, tool) {
    const schema = tool.inputSchema || { type: "object", properties: {} };
    return {
        type: "function",
        function: {
            name: mcpToolName(serverName, tool.name),
            description: tool.description || `MCP tool ${tool.name} from ${serverName}`,
            parameters: schema,
        },
    };
}

export function validServerEntry(entry) {
    return (
        entry &&
        typeof entry === "object" &&
        typeof entry.name === "string" &&
        SERVER_NAME_RE.test(entry.name) &&
        typeof entry.command === "string" &&
        Boolean(entry.command.trim()) &&
        (entry.args === undefined || Array.isArray(entry.args)) &&
        (entry.env === undefined || (entry.env && typeof entry.env === "object" && !Array.isArray(entry.env)))
    );
}

function loadWantedServers() {
    const raw = loadMcpConfig()?.servers;
    if (!Array.isArray(raw)) return [];
    return raw.filter((entry) => {
        if (validServerEntry(entry)) return true;
        console.error(`tabyBot: skipping invalid MCP server entry: ${JSON.stringify(entry)?.slice(0, 200)}`);
        return false;
    });
}

async function closeEntry(name) {
    const entry = servers.get(name);
    if (!entry) return;
    try {
        await entry.client.close();
    } catch {
        // 이미 닫혔거나 종료된 서버다
    }
    servers.delete(name);
}

let sdk;
function loadMcpSdk() {
    sdk ??= Promise.all([import("@modelcontextprotocol/sdk/client/index.js"), import("@modelcontextprotocol/sdk/client/stdio.js")]).then(
        ([client, stdio]) => ({ Client: client.Client, StdioClientTransport: stdio.StdioClientTransport }),
    );
    return sdk;
}

const MCP_ENV_ALLOWLIST = new Set([
    "PATH",
    "HOME",
    "USER",
    "LOGNAME",
    "SHELL",
    "TMPDIR",
    "TMP",
    "TEMP",
    "LANG",
    "LC_ALL",
    "LC_CTYPE",
    "TERM",
    "DISPLAY",
    "WAYLAND_DISPLAY",
    "XDG_CONFIG_HOME",
    "XDG_CACHE_HOME",
    "XDG_DATA_HOME",
    "XDG_STATE_HOME",
    "XDG_RUNTIME_DIR",
    "SSL_CERT_FILE",
    "SSL_CERT_DIR",
    "NODE_EXTRA_CA_CERTS",
    "SystemRoot",
    "ComSpec",
    "PATHEXT",
    "APPDATA",
    "LOCALAPPDATA",
    "USERPROFILE",
]);

function resolvedServerEnv(server) {
    const env = {};
    for (const [key, value] of Object.entries(process.env)) {
        if (MCP_ENV_ALLOWLIST.has(key)) env[key] = value;
    }
    for (const [key, value] of Object.entries(server.env || {})) env[key] = fillSecretPlaceholders(value);
    return env;
}

async function connectServer(server) {
    const { Client, StdioClientTransport } = await loadMcpSdk();
    const transport = new StdioClientTransport({
        command: server.command,
        args: server.args || [],
        env: resolvedServerEnv(server),
    });
    const client = new Client({ name: "tabybot", version: "0.7.0" }, { capabilities: {} });
    const timer = setTimeout(() => {
        transport.close().catch((err) => console.warn(`tabyBot: MCP transport close failed (${server.name}):`, err?.message || err));
    }, CONNECT_TIMEOUT_MS);
    try {
        await client.connect(transport);
        const { tools } = await client.listTools();
        servers.set(server.name, {
            client,
            tools: tools.map((t) => mcpToolToOpenAI(server.name, t)),
            configKey: JSON.stringify(server),
        });
    } catch (err) {
        try {
            await client.close();
        } catch {
            // 이미 닫혔다
        }
        try {
            await transport.close();
        } catch {
            // 이미 닫혔다
        }
        throw err;
    } finally {
        clearTimeout(timer);
    }
}

async function syncMcpServersInner() {
    const wanted = loadWantedServers();
    const wantedNames = new Set(wanted.map((s) => s.name));

    for (const name of [...servers.keys()]) {
        if (!wantedNames.has(name)) await closeEntry(name);
    }
    for (const name of [...failures.keys()]) {
        if (!wantedNames.has(name)) failures.delete(name);
    }

    const now = Date.now();
    await Promise.allSettled(
        wanted.map(async (server) => {
            const configKey = JSON.stringify(server);
            if (servers.get(server.name)?.configKey === configKey) return;
            const failed = failures.get(server.name);
            if (failed?.configKey === configKey && failed.retryAt > now) return;
            await closeEntry(server.name);
            try {
                await connectServer(server);
                failures.delete(server.name);
            } catch (err) {
                failures.set(server.name, { configKey, retryAt: Date.now() + RETRY_BACKOFF_MS });
                console.error(`tabyBot: MCP ${server.name} failed:`, err.message || err);
            }
        }),
    );
}

export function syncMcpServers() {
    if (!syncing) {
        syncing = syncMcpServersInner().finally(() => {
            syncing = null;
        });
    }
    return syncing;
}

export function getMcpServerStatus() {
    const out = {};
    for (const [name, entry] of servers) {
        out[name] = { connected: true, tools: entry.tools.length };
    }
    for (const name of failures.keys()) {
        if (!out[name]) out[name] = { connected: false, failed: true };
    }
    return out;
}

export function getDynamicMcpToolDefinitions() {
    const defs = [];
    for (const entry of servers.values()) {
        defs.push(...entry.tools);
    }
    return defs;
}

export async function invokeMcpTool(name, args, ctx = {}) {
    const parsed = parseMcpToolName(name);
    if (!parsed) return { error: "Invalid MCP tool name" };
    const entry = servers.get(parsed.serverName);
    if (!entry) {
        return {
            error: mcpConfigEditHint(parsed.serverName),
        };
    }

    try {
        const result = await entry.client.callTool(
            {
                name: parsed.toolName,
                arguments: args || {},
            },
            undefined,
            { signal: ctx.signal },
        );
        const text = (result.content || [])
            .filter((c) => c.type === "text")
            .map((c) => c.text)
            .join("\n");
        return { content: text || JSON.stringify(result) };
    } catch (err) {
        return { error: err.message || String(err) };
    }
}

export async function disconnectMcpServers() {
    for (const entry of servers.values()) {
        try {
            await entry.client.close();
        } catch {
            // 이미 닫혔다
        }
    }
    servers.clear();
}
