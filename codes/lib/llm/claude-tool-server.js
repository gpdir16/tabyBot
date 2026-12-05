import fs from "node:fs";
import net from "node:net";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";

const tools = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const socketPath = process.env.TABYBOT_TOOL_SOCKET;
const token = process.env.TABYBOT_TOOL_TOKEN;

const waiting = new Map();
let seq = 0;
let socket = null;
let closing = false;

function connect() {
    return new Promise((resolve) => {
        if (!socketPath) return resolve();
        const conn = net.createConnection(socketPath);
        let buffer = "";
        conn.setEncoding("utf8");
        conn.on("connect", () => {
            socket = conn;
            resolve();
        });
        conn.on("data", (chunk) => {
            buffer += chunk;
            for (let at = buffer.indexOf("\n"); at !== -1; at = buffer.indexOf("\n")) {
                const line = buffer.slice(0, at);
                buffer = buffer.slice(at + 1);
                const reply = JSON.parse(line);
                waiting.get(reply.id)?.(reply.result);
                waiting.delete(reply.id);
            }
        });
        conn.on("error", () => resolve());
        conn.on("close", () => {
            closing = socket !== null;
            socket = null;
        });
    });
}

await connect();

const server = new Server({ name: "tabybot-tools", version: "1.0.0" }, { capabilities: { tools: {} } });
server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools }));
server.setRequestHandler(CallToolRequestSchema, (request) => {
    if (closing) {
        return new Promise(() => {
            // 답하지 않음
        });
    }
    if (!socket) return Promise.resolve({ isError: true, content: [{ type: "text", text: "tabyBot is not reachable." }] });
    const id = ++seq;
    const call = {
        id,
        token,
        toolUseId: request.params._meta?.["claudecode/toolUseId"] || null,
        name: request.params.name,
        arguments: request.params.arguments || {},
    };
    return new Promise((resolve) => {
        waiting.set(id, resolve);
        socket.write(`${JSON.stringify(call)}\n`);
    });
});
process.stdin.on("close", () => process.exit(0));
await server.connect(new StdioServerTransport());
