import { loadMcpConfig, saveMcpConfig } from "../config-loader.js";
import { getMcpServerStatus, syncMcpServers, validServerEntry } from "./servers.js";

export function mcpPayload() {
    const status = getMcpServerStatus();
    const raw = loadMcpConfig()?.servers;
    const list = Array.isArray(raw) ? raw : [];
    return {
        servers: list.map((s) => ({
            name: typeof s?.name === "string" ? s.name : "",
            command: typeof s?.command === "string" ? s.command : "",
            args: Array.isArray(s?.args) ? s.args.map(String) : [],
            envKeys: s?.env && typeof s.env === "object" && !Array.isArray(s.env) ? Object.keys(s.env) : [],
            status: status[s?.name] || { connected: false },
        })),
    };
}

export function normalizeMcpEntry(body, prev) {
    const name = String(body?.name ?? prev?.name ?? "").trim();
    const command = String(body?.command ?? prev?.command ?? "").trim();
    const args = body?.args !== undefined ? (Array.isArray(body.args) ? body.args.map(String) : null) : Array.isArray(prev?.args) ? prev.args : [];
    if (args === null) return { error: "invalid_args" };
    const entry = { name, command };
    if (args.length) entry.args = args;
    const env = prev?.env && typeof prev.env === "object" && !Array.isArray(prev.env) ? { ...prev.env } : {};
    if (body?.env !== undefined) {
        if (!body.env || typeof body.env !== "object" || Array.isArray(body.env)) return { error: "invalid_env" };
        for (const [k, v] of Object.entries(body.env)) {
            const key = String(k).trim();
            if (!key) return { error: "invalid_env_key" };
            if (v === null) delete env[key];
            else env[key] = String(v);
        }
    }
    if (Object.keys(env).length) entry.env = env;
    if (!validServerEntry(entry)) return { error: "invalid_server" };
    return { entry };
}

export function saveMcpAndSync(conf) {
    saveMcpConfig(conf);
    void syncMcpServers().catch((err) => console.error("tabyBot: MCP sync failed:", err?.message || err));
}

export function addMcpServer(body, conf) {
    const result = normalizeMcpEntry(body, null);
    if (result.error) return result;
    const list = Array.isArray(conf.servers) ? conf.servers : [];
    if (list.some((s) => s?.name === result.entry.name)) return { error: "mcp_exists" };
    conf.servers = [...list, result.entry];
    saveMcpAndSync(conf);
    return { ok: true };
}

export function updateMcpServer(name, body, conf) {
    const list = Array.isArray(conf.servers) ? conf.servers : [];
    const idx = list.findIndex((s) => s?.name === name);
    if (idx < 0) return { error: "not_found" };
    const result = normalizeMcpEntry({ ...body, name }, list[idx]);
    if (result.error) return result;
    list[idx] = result.entry;
    conf.servers = list;
    saveMcpAndSync(conf);
    return { ok: true };
}

export function removeMcpServer(name, conf) {
    const list = Array.isArray(conf.servers) ? conf.servers : [];
    const next = list.filter((s) => s?.name !== name);
    if (next.length === list.length) return { error: "not_found" };
    conf.servers = next;
    saveMcpAndSync(conf);
    return { ok: true };
}
