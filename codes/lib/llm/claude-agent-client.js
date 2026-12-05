import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { sanitizeMessagesForApi, sanitizeTextForLlm } from "./sanitize-messages.js";
import { requestWithRetry } from "./transport.js";
import { buildStreamResult } from "./responses-request.js";
import { stoppedError, throwIfAborted } from "./transport.js";

const TOOL_SERVER = "t";
const TOOL_PREFIX = `mcp__${TOOL_SERVER}__`;
const RESUME_MARKER = "(tool results above)";
const EMPTY_TEXT = "(no content)";
const INTERRUPTED_RESULT = "[tool call interrupted: no result recorded]";
const CLI_VERSION = "0.0.0";
const TOOLS_READY_TIMEOUT_MS = 15_000;
const AUTH_REFRESH_TIMEOUT_MS = 15_000;
const LIVE_RESULT_CHARS = 40_000;
const LIVE_RESULTS_TOTAL_CHARS = 150_000;
const MAX_CONVERSATIONS = 30;
const MAX_LIVE = 3;
const IDLE_CLOSE_MS = 10 * 60_000;
const TOOLS_CLOSE_MS = 60 * 60_000;
const INFO_TTL_MS = 30 * 60_000;
const CLOSE_CLEANUP_MS = 5000;
const WORK_DIR = path.join(os.tmpdir(), "tabybot-claude-agent");
const TOOL_SERVER_SCRIPT = fileURLToPath(new URL("./claude-tool-server.js", import.meta.url));

let sdkQuery;
async function loadQuery() {
    sdkQuery ??= (await import("@anthropic-ai/claude-agent-sdk")).query;
    return sdkQuery;
}

const ENV_ALLOW = [
    "PATH",
    "HOME",
    "USER",
    "LOGNAME",
    "SHELL",
    "LANG",
    "LC_ALL",
    "TMPDIR",
    "TZ",
    "CLAUDE_CONFIG_DIR",
    "CLAUDE_CODE_OAUTH_TOKEN",
    "HTTP_PROXY",
    "HTTPS_PROXY",
    "NO_PROXY",
    "http_proxy",
    "https_proxy",
    "no_proxy",
    "NODE_EXTRA_CA_CERTS",
    "SSL_CERT_FILE",
    "XDG_CONFIG_HOME",
    "XDG_DATA_HOME",
    "XDG_RUNTIME_DIR",
    "DBUS_SESSION_BUS_ADDRESS",
    "APPDATA",
    "LOCALAPPDATA",
    "USERPROFILE",
    "SystemRoot",
];

const EFFORT_LEVELS = ["low", "medium", "high", "xhigh", "max"];
const AUTH_ERRORS = new Set(["authentication_failed", "oauth_org_not_allowed", "account_on_hold", "verification_required"]);

function sha(...parts) {
    const hash = crypto.createHash("sha256");
    for (const part of parts) hash.update(typeof part === "string" ? part : JSON.stringify(part)).update("\0");
    return hash.digest("hex");
}

export function buildClaudeEnv(envOverride) {
    const env = {};
    for (const name of ENV_ALLOW) if (process.env[name] !== undefined) env[name] = process.env[name];
    return {
        ...env,
        DISABLE_AUTOUPDATER: "1",
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
        DISABLE_TELEMETRY: "1",
        DISABLE_ERROR_REPORTING: "1",
        CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY: "1",
        DISABLE_FEEDBACK_COMMAND: "1",
        DISABLE_BUG_COMMAND: "1",
        CLAUDE_AGENT_SDK_CLIENT_APP: "tabybot",
        MCP_CONNECTION_NONBLOCKING: "0",
        CLAUDE_CODE_MAX_RETRIES: "2",
        DISABLE_AUTO_COMPACT: "1",
        MAX_MCP_OUTPUT_TOKENS: "100000000",
        MCP_TOOL_TIMEOUT: String(24 * 60 * 60_000),
        ...envOverride,
    };
}

function imageBlock(url) {
    const match = /^data:([^;,]+);base64,(.*)$/s.exec(String(url || ""));
    if (match) return { type: "image", source: { type: "base64", media_type: match[1], data: match[2] } };
    return { type: "image", source: { type: "url", url: String(url || "") } };
}

function userBlocks(content) {
    if (typeof content === "string") return content ? [{ type: "text", text: content }] : [];
    if (!Array.isArray(content)) return [];
    const blocks = [];
    for (const part of content) {
        if (part?.type === "text" && part.text) blocks.push({ type: "text", text: part.text });
        else if (part?.type === "image_url") blocks.push(imageBlock(part.image_url?.url));
    }
    return blocks;
}

function textOf(content) {
    if (typeof content === "string") return content;
    if (!Array.isArray(content)) return "";
    return content.map((part) => (part?.type === "text" ? part.text || "" : "")).join("");
}

function parseArguments(raw) {
    if (raw && typeof raw === "object") return raw;
    try {
        const parsed = JSON.parse(raw || "{}");
        return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
    } catch {
        return {};
    }
}

function assistantSig(text, toolIds) {
    return sha("assistant", String(text || "").trim(), toolIds);
}

function markToolObservations(messages) {
    let afterTool = false;
    return messages.map((m) => {
        const observation =
            afterTool && m?.role === "user" && !m.id && !m.queued && Array.isArray(m.content) && m.content.some((part) => part?.type === "image_url");
        afterTool = m?.role === "tool" || observation;
        return observation ? { ...m, toolObservation: true } : m;
    });
}

function toAnthropicMessages(messages) {
    let system = "";
    const out = [];
    const pendingTools = new Set();

    const pushUser = (blocks, toolResults = []) => {
        let last = out[out.length - 1];
        if (last?.role !== "user") {
            last = { role: "user", results: [], blocks: [] };
            out.push(last);
        }
        last.results.push(...toolResults);
        last.blocks.push(...blocks);
    };
    const closePendingTools = () => {
        if (!pendingTools.size) return;
        pushUser(
            [],
            [...pendingTools].map((id) => ({ type: "tool_result", tool_use_id: id, content: INTERRUPTED_RESULT })),
        );
        pendingTools.clear();
    };
    const foldObservation = (blocks) => {
        const last = out[out.length - 1];
        const result = last?.role === "user" && !last.blocks.length ? last.results[last.results.length - 1] : null;
        if (!result) return false;
        if (typeof result.content === "string") result.content = [{ type: "text", text: result.content }];
        result.content.push(...blocks);
        return true;
    };

    messages.forEach((m, index) => {
        if (m.role === "system" && index === 0) {
            system = textOf(m.content);
            return;
        }
        if (m.role === "tool") {
            if (!pendingTools.delete(m.tool_call_id)) return;
            pushUser([], [{ type: "tool_result", tool_use_id: m.tool_call_id, content: textOf(m.content) || EMPTY_TEXT }]);
            return;
        }
        if (m.toolObservation && !pendingTools.size && foldObservation(userBlocks(m.content))) return;
        closePendingTools();
        if (m.role === "assistant") {
            const text = textOf(m.content);
            const calls = (m.tool_calls || []).filter((tc) => tc?.id && tc.function?.name);
            const blocks = [];
            if (text) blocks.push({ type: "text", text });
            for (const tc of calls) {
                blocks.push({ type: "tool_use", id: tc.id, name: TOOL_PREFIX + tc.function.name, input: parseArguments(tc.function.arguments) });
                pendingTools.add(tc.id);
            }
            if (!blocks.length) blocks.push({ type: "text", text: EMPTY_TEXT });
            if (!out.length) pushUser([{ type: "text", text: EMPTY_TEXT }]);
            out.push({
                role: "assistant",
                blocks,
                sig: assistantSig(
                    text,
                    calls.map((tc) => tc.id),
                ),
            });
            return;
        }
        pushUser(userBlocks(m.content));
    });
    closePendingTools();
    if (out[out.length - 1]?.role !== "user") pushUser([{ type: "text", text: "Continue." }]);

    return {
        system,
        messages: out.map((m) => {
            if (m.role === "assistant") return { role: "assistant", content: m.blocks, sig: m.sig };
            const blocks = m.results.length || m.blocks.length ? m.blocks : [{ type: "text", text: EMPTY_TEXT }];
            const body = [...m.results, ...blocks];
            return { role: "user", results: m.results, blocks, body, sig: sha("user", body) };
        }),
    };
}

const conversations = new Map();
const lives = new Set();
const closing = new Set();

function newConversation() {
    return { key: null, sigs: [], entries: [], tools: null, proc: null, busy: false };
}

function conversation(cacheKey) {
    if (!cacheKey) return newConversation();
    const id = String(cacheKey);
    let conv = conversations.get(id);
    if (conv?.busy) return newConversation();
    if (conv) conversations.delete(id);
    else conv = newConversation();
    conversations.set(id, conv);
    if (conversations.size > MAX_CONVERSATIONS) {
        const [oldestId, oldest] = conversations.entries().next().value;
        if (!oldest.busy) {
            oldest.proc?.close();
            conversations.delete(oldestId);
        }
    }
    return conv;
}

process.once("exit", () => {
    for (const live of [...lives]) live.close();
    for (const live of [...closing]) live.cleanup();
});

const CHAIN_TYPES = new Set(["user", "assistant", "attachment"]);

function isSnapshot(entry) {
    return entry?.type === "attachment" && entry.attachment?.type === "prompt_snapshot";
}

function entryRole(entry) {
    if (entry.type === "assistant") return "assistant";
    return entry.type === "user" && !entry.isMeta ? "user" : null;
}

function splitUnits(entries) {
    const units = [];
    const head = [];
    for (const entry of entries) {
        const role = entryRole(entry);
        let unit = units[units.length - 1];
        if (role && unit?.role !== role) {
            unit = { role, entries: units.length ? [] : [...head] };
            units.push(unit);
        }
        if (unit) unit.entries.push(entry);
        else head.push(entry);
    }
    return units;
}

function blockIds(blocks, type, field) {
    return blocks
        .filter((block) => block?.type === type)
        .map((block) => block[field])
        .sort()
        .join(",");
}

function unitMatches(unit, message) {
    if (!unit || unit.role !== message.role) return false;
    const blocks = unit.entries
        .filter((entry) => entryRole(entry))
        .flatMap((entry) => (Array.isArray(entry.message?.content) ? entry.message.content : [{ type: "text", text: entry.message?.content }]));
    if (message.role === "assistant") return blockIds(blocks, "tool_use", "id") === blockIds(message.content, "tool_use", "id");
    return blocks.length > 0 && blockIds(blocks, "tool_result", "tool_use_id") === blockIds(message.results, "tool_result", "tool_use_id");
}

function buildTranscript({ conv, model, system, messages, sessionId, cwd, resume }) {
    const entries = [];
    let parentUuid = null;
    const push = (entry) => {
        entries.push({ ...entry, parentUuid, sessionId });
        parentUuid = entry.uuid;
    };
    const last = messages.length - 1;
    const units = splitUnits(conv.entries);
    let kept = 0;
    while (kept < last && conv.sigs[kept] === messages[kept].sig && unitMatches(units[kept], messages[kept])) kept += 1;

    let clock = Date.now() - (messages.length + 1) * 1000;
    const base = { isSidechain: false, userType: "external", entrypoint: "sdk-ts", cwd, version: CLI_VERSION, gitBranch: "HEAD" };
    const make = (entry) => {
        clock += 1;
        push({ ...base, ...entry, uuid: crypto.randomUUID(), timestamp: new Date(clock).toISOString() });
    };
    const usage = { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };

    if (resume) {
        make({
            type: "attachment",
            attachment: {
                type: "prompt_snapshot",
                systemPrompt: [system],
                reminderFold: false,
                echoWireToolInputs: false,
                contextRendering: "announced",
            },
        });
    }
    for (const unit of units.slice(0, kept)) {
        for (const entry of unit.entries) {
            push(entry);
            clock = Math.max(clock, Date.parse(entry.timestamp) || 0);
        }
    }
    messages.forEach((m, i) => {
        if (i < kept || (i === last && !resume)) return;
        if (m.role === "user") {
            make({ type: "user", message: { role: "user", content: m.body } });
            const date =
                i === 0 && i !== last ? /^\[(\d{4}-\d{2}-\d{2}) /.exec(m.blocks.find((block) => block.type === "text")?.text || "")?.[1] : null;
            if (date) {
                make({
                    type: "attachment",
                    attachment: { type: "date", date },
                    rendered: [{ content: `<system-reminder>\nToday's date is ${date}.\n</system-reminder>` }],
                    renderedRole: "system",
                });
            }
            return;
        }
        const stop_reason = m.content.some((block) => block.type === "tool_use") ? "tool_use" : "end_turn";
        for (const block of m.content) {
            make({
                type: "assistant",
                message: {
                    id: `msg_taby_${i}`,
                    type: "message",
                    role: "assistant",
                    model,
                    content: [block],
                    stop_reason,
                    stop_sequence: null,
                    usage,
                },
                requestedModel: model,
            });
        }
    });
    return { entries, covered: resume ? messages.length : last };
}

function toolList(tools) {
    return (tools || [])
        .filter((tool) => tool?.function?.name)
        .map((tool) => ({
            name: tool.function.name,
            description: tool.function.description || "",
            inputSchema: tool.function.parameters || { type: "object", properties: {} },
            _meta: { "anthropic/alwaysLoad": true },
        }));
}

function toolsFile(list) {
    const body = JSON.stringify(list);
    const file = path.join(WORK_DIR, `tools-${sha(body).slice(0, 16)}.json`);
    if (!fs.existsSync(file)) fs.writeFileSync(file, body);
    return file;
}

function socketPath() {
    const name = crypto.randomBytes(6).toString("hex");
    return process.platform === "win32" ? `\\\\.\\pipe\\tabybot-claude-${name}` : path.join(WORK_DIR, `${name}.sock`);
}

function toMcpResult(content) {
    const blocks = typeof content === "string" ? [{ type: "text", text: content }] : content;
    return {
        content: blocks.map((block) => {
            if (block.type !== "image") return { type: "text", text: block.text || "" };
            if (block.source?.type === "base64") return { type: "image", data: block.source.data, mimeType: block.source.media_type };
            return { type: "text", text: `[image: ${block.source?.url || ""}]` };
        }),
    };
}

async function waitForTools(run) {
    const deadline = Date.now() + TOOLS_READY_TIMEOUT_MS;
    for (;;) {
        const servers = await run.mcpServerStatus();
        const status = servers?.find((server) => server.name === TOOL_SERVER)?.status;
        if (status === "connected") return;
        if (status === "failed" || Date.now() > deadline) throw new Error(`tool server not ready (${status || "missing"})`);
        await new Promise((resolve) => setTimeout(resolve, 20));
    }
}

function configDir(env) {
    return env.CLAUDE_CONFIG_DIR || path.join(env.HOME || os.homedir(), ".claude");
}

function removeLocalTranscript(env, cwd, sessionId) {
    const base = path.join(configDir(env), "projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"), sessionId);
    for (const target of [`${base}.jsonl`, base]) {
        try {
            fs.rmSync(target, { force: true, recursive: true });
        } catch {
            // 정리 실패는 응답에 영향이 없음.
        }
    }
}

function toUsage(usage) {
    if (!usage) return undefined;
    const cached = usage.cache_read_input_tokens || 0;
    const prompt = (usage.input_tokens || 0) + cached + (usage.cache_creation_input_tokens || 0);
    const completion = usage.output_tokens || 0;
    const written = usage.cache_creation || {};
    const ttl = written.ephemeral_1h_input_tokens > 0 ? 3_600_000 : written.ephemeral_5m_input_tokens > 0 ? 300_000 : undefined;
    return {
        prompt_tokens: prompt,
        completion_tokens: completion,
        total_tokens: prompt + completion,
        prompt_tokens_details: { cached_tokens: cached, cache_write_tokens: usage.cache_creation_input_tokens || 0 },
        ...(ttl ? { cache_ttl_ms: ttl } : {}),
    };
}

function failure(kind, text, stderr) {
    if (AUTH_ERRORS.has(kind) || /not logged in|please run \/login|invalid api key/i.test(text || "")) {
        invalidateClaudeInfo();
        const err = new Error(`Claude is not signed in. Sign in from the provider settings, then try again. (${text || kind})`);
        err.code = "CLAUDE_AUTH_REQUIRED";
        return err;
    }
    const detail = text || stderr.trim().split("\n").slice(-5).join("\n") || kind || "unknown error";
    return new Error(`Claude Agent SDK error: ${detail}`);
}

function blockText(blocks) {
    return blocks
        .filter((block) => block.type === "text")
        .map((block) => block.text)
        .join("");
}

function blockToolCalls(blocks) {
    return blocks
        .filter((block) => block.type === "tool_use")
        .map((block) => ({
            id: block.id,
            type: "function",
            function: {
                name: block.name.startsWith(TOOL_PREFIX) ? block.name.slice(TOOL_PREFIX.length) : block.name,
                arguments: JSON.stringify(block.input ?? {}),
            },
        }));
}

function reportedContextWindow(result) {
    let best = null;
    for (const usage of Object.values(result?.modelUsage || {})) {
        const used = (usage.inputTokens || 0) + (usage.cacheReadInputTokens || 0) + (usage.cacheCreationInputTokens || 0);
        if (usage.contextWindow > 0 && (!best || used > best.used)) best = { used, contextWindow: usage.contextWindow };
    }
    return best?.contextWindow || null;
}

function createInbox() {
    const queue = [];
    let wake = null;
    let ended = false;
    const next = () => {
        if (queue.length) return Promise.resolve({ done: false, value: queue.shift() });
        if (ended) return Promise.resolve({ done: true, value: undefined });
        return new Promise((resolve) => {
            wake = () => resolve(next());
        });
    };
    const notify = () => {
        const fn = wake;
        wake = null;
        fn?.();
    };
    return {
        push(content) {
            queue.push({ type: "user", message: { role: "user", content }, parent_tool_use_id: null });
            notify();
        },
        end() {
            ended = true;
            notify();
        },
        [Symbol.asyncIterator]: () => ({ next }),
    };
}

class LiveProcess {
    constructor(conv, { env, cwd, sessionId, hasTools }) {
        this.conv = conv;
        this.env = env;
        this.cwd = cwd;
        this.sessionId = sessionId;
        this.inbox = createInbox();
        this.abortController = new AbortController();
        this.token = crypto.randomBytes(16).toString("hex");
        this.sockets = new Set();
        this.server = null;
        this.socketFile = null;
        this.run = null;
        this.closed = false;
        this.stderr = "";
        this.state = "idle";
        this.turnOpen = false;
        this.turnWaiters = [];
        this.toolsReady = !hasTools;
        this.expected = [];
        this.calls = new Map();
        this.held = new Map();
        this.current = null;
        this.apiError = null;
        this.onContextWindow = null;
        this.timer = null;
        this.usedAt = Date.now();
        lives.add(this);
    }

    listen() {
        this.socketFile = socketPath();
        this.server = net.createServer((socket) => {
            this.sockets.add(socket);
            let buffer = "";
            socket.setEncoding("utf8");
            socket.on("data", (chunk) => {
                buffer += chunk;
                for (let at = buffer.indexOf("\n"); at !== -1; at = buffer.indexOf("\n")) {
                    const call = JSON.parse(buffer.slice(0, at));
                    buffer = buffer.slice(at + 1);
                    if (call.token !== this.token) {
                        socket.destroy();
                        return;
                    }
                    this.onToolCall(call, (result) => socket.write(`${JSON.stringify({ id: call.id, result })}\n`));
                }
            });
            socket.on("error", () => {
                // 소켓 오류는 close에서 정리한다
            });
            socket.on("close", () => this.sockets.delete(socket));
        });
        return new Promise((resolve, reject) => {
            this.server.once("error", reject);
            this.server.listen(this.socketFile, resolve);
        });
    }

    start(options, loaded) {
        const seen = new Set(loaded.map((entry) => entry.uuid));
        this.run = sdkQuery({
            prompt: this.inbox,
            options: {
                ...options,
                cwd: this.cwd,
                env: this.env,
                abortController: this.abortController,
                includePartialMessages: true,
                sessionStore: {
                    append: (key, entries) => {
                        if (!key?.subpath && !this.closed) {
                            for (const entry of entries) {
                                if (!CHAIN_TYPES.has(entry?.type) || isSnapshot(entry) || seen.has(entry.uuid)) continue;
                                seen.add(entry.uuid);
                                this.conv.entries.push(entry);
                            }
                        }
                        return Promise.resolve();
                    },
                    load: (key) => Promise.resolve(key?.subpath ? null : loaded),
                },
                sessionStoreFlush: "eager",
                ...(loaded.length ? { resume: this.sessionId } : { sessionId: this.sessionId }),
                stderr: (chunk) => {
                    this.stderr = (this.stderr + chunk).slice(-4000);
                },
            },
        });
        this.pump();
    }

    async pump() {
        try {
            for await (const message of this.run) this.handle(message);
            this.fail("Claude process ended.");
        } catch (err) {
            this.fail(String(err?.message || err));
        }
    }

    handle(message) {
        if (this.closed || message.parent_tool_use_id) return;
        if (message.type === "stream_event") this.onEvent(message.event);
        else if (message.type === "result") this.onResult(message);
        else if (message.type === "assistant" && message.error) this.apiError = { kind: message.error, text: textOf(message.message?.content) };
        else if (message.type === "assistant") this.current?.blocks.push(...(message.message?.content || []));
    }

    onEvent(event) {
        const cur = this.current;
        if (event?.type === "message_start") {
            if (!cur?.started) {
                this.close();
                return;
            }
            cur.blocks = [];
            cur.text = "";
            cur.usage = { ...event.message?.usage };
            if (cur.probe) {
                this.current = null;
                cur.done(null, { usage: toUsage(cur.usage) });
                this.close();
            }
            return;
        }
        if (!cur?.started) return;
        if (event?.type === "content_block_delta" && event.delta?.type === "text_delta" && event.delta.text) {
            cur.text += event.delta.text;
            cur.onTextDelta?.(event.delta.text, cur.text);
        } else if (event?.type === "message_delta") {
            cur.usage = { ...cur.usage };
            for (const [name, value] of Object.entries(event.usage || {})) if (value != null) cur.usage[name] = value;
        } else if (event?.type === "message_stop") {
            this.finish();
        }
    }

    finish() {
        const cur = this.current;
        if (!cur?.blocks.length) return;
        this.current = null;
        const text = blockText(cur.blocks);
        const calls = blockToolCalls(cur.blocks);
        const usable = cur.allowTools ? calls : [];
        this.conv.sigs.push(
            assistantSig(
                sanitizeTextForLlm(text),
                usable.map((call) => call.id),
            ),
        );
        this.state = usable.length ? "tools" : "idle";
        this.expected = usable.map((call) => ({ id: call.id, name: call.function.name }));
        cur.done(null, buildStreamResult(text, usable, toUsage(cur.usage)));
        if (calls.length && !usable.length) this.close();
        else this.arm();
    }

    onResult(message) {
        this.turnOpen = false;
        for (const wake of this.turnWaiters.splice(0)) wake();
        const contextWindow = reportedContextWindow(message);
        if (contextWindow) this.onContextWindow?.(contextWindow);

        const cur = this.current;
        const apiError = this.apiError;
        this.apiError = null;
        if (cur?.started) {
            if (!apiError && cur.blocks.length) {
                this.finish();
            } else {
                this.current = null;
                cur.done(failure(apiError?.kind || message.subtype, apiError?.text || (message.errors || []).join("\n"), this.stderr));
            }
        }
        if (apiError || this.state === "tools") this.close();
    }

    onToolCall(call, respond) {
        const id = call.toolUseId || this.expected.find((item) => item.name === call.name && !this.calls.has(item.id))?.id;
        if (!id) {
            respond({ isError: true, content: [{ type: "text", text: "Unknown tool call." }] });
        } else if (this.held.has(id)) {
            respond(this.held.get(id));
            this.held.delete(id);
        } else {
            this.calls.set(id, respond);
        }
    }

    deliver(results) {
        for (const result of results) {
            const payload = toMcpResult(result.content);
            const respond = this.calls.get(result.tool_use_id);
            if (respond) {
                this.calls.delete(result.tool_use_id);
                respond(payload);
            } else {
                this.held.set(result.tool_use_id, payload);
            }
        }
    }

    turnClosed() {
        if (!this.turnOpen) return Promise.resolve();
        return new Promise((resolve) => this.turnWaiters.push(resolve));
    }

    accepts(messages) {
        const last = messages.length - 1;
        const sigs = this.conv.sigs;
        if (this.closed || this.current || sigs.length !== last) return null;
        for (let i = 0; i < last; i += 1) if (sigs[i] !== messages[i].sig) return null;
        const tail = messages[last];
        if (this.state === "idle") return tail.results.length ? null : "prompt";
        const expected = this.expected
            .map((item) => item.id)
            .sort()
            .join(",");
        if (blockIds(tail.results, "tool_result", "tool_use_id") !== expected || tail.blocks.length) return null;
        const sizes = tail.results.map((result) => textOf(result.content).length);
        const total = sizes.reduce((sum, size) => sum + size, 0);
        return sizes.every((size) => size <= LIVE_RESULT_CHARS) && total <= LIVE_RESULTS_TOTAL_CHARS ? "tools" : null;
    }

    request({ mode, tail, allowTools, onTextDelta, signal, onContextWindow, probe = false }) {
        this.usedAt = Date.now();
        clearTimeout(this.timer);
        this.onContextWindow = onContextWindow;
        this.apiError = null;
        return new Promise((resolve, reject) => {
            const cur = { blocks: [], text: "", usage: null, started: false, allowTools, onTextDelta, probe };
            const drop = (err) => {
                if (this.current !== cur) return;
                this.current = null;
                this.close();
                cur.done(err);
            };
            const onAbort = () => drop(stoppedError(cur.text));
            cur.done = (err, value) => {
                signal?.removeEventListener("abort", onAbort);
                if (err) reject(err);
                else resolve(value);
            };
            this.current = cur;
            signal?.addEventListener("abort", onAbort, { once: true });
            this.feed(cur, mode, tail).catch((err) => drop(failure(null, String(err?.message || err), this.stderr)));
        });
    }

    async feed(cur, mode, tail) {
        if (mode === "tools") {
            this.conv.sigs.push(tail.sig);
            cur.started = true;
            this.deliver(tail.results);
            return;
        }
        if (mode === "resume") {
            cur.started = true;
            this.turnOpen = true;
            return;
        }
        await this.turnClosed();
        if (!this.toolsReady) {
            await waitForTools(this.run);
            this.toolsReady = true;
        }
        if (this.current !== cur) return;
        this.conv.sigs.push(tail.sig);
        cur.started = true;
        this.turnOpen = true;
        this.inbox.push(tail.body);
    }

    arm() {
        clearTimeout(this.timer);
        this.timer = setTimeout(() => this.close(), this.state === "tools" ? TOOLS_CLOSE_MS : IDLE_CLOSE_MS);
        this.timer.unref?.();
    }

    fail(text) {
        if (this.closed) return;
        const cur = this.current;
        this.current = null;
        this.close();
        cur?.done(failure(null, text, this.stderr));
    }

    close() {
        if (this.closed) return;
        this.closed = true;
        lives.delete(this);
        if (this.conv.proc === this) this.conv.proc = null;
        clearTimeout(this.timer);
        for (const wake of this.turnWaiters.splice(0)) wake();
        this.inbox.end();
        this.abortController.abort();
        closing.add(this);
        setTimeout(() => this.cleanup(), CLOSE_CLEANUP_MS).unref?.();
        const cur = this.current;
        this.current = null;
        cur?.done(failure(null, "Claude process closed.", this.stderr));
    }

    cleanup() {
        if (!closing.delete(this)) return;
        for (const socket of this.sockets) socket.destroy();
        this.server?.close();
        if (this.socketFile && process.platform !== "win32") {
            try {
                fs.rmSync(this.socketFile, { force: true });
            } catch {
                // 정리 실패는 응답에 영향이 없음.
            }
        }
        removeLocalTranscript(this.env, this.cwd, this.sessionId);
    }
}

function makeRoom() {
    const idle = [...lives].filter((live) => !live.current).sort((a, b) => a.usedAt - b.usedAt);
    while (lives.size >= MAX_LIVE && idle.length) idle.shift().close();
}

async function startLive(conv, { model, system, messages, list, level, resume, envOverride, probe = false }) {
    if (!probe) makeRoom();
    const cwd = WORK_DIR;
    fs.mkdirSync(cwd, { recursive: true, mode: 0o700 });
    const sessionId = crypto.randomUUID();
    const transcript = buildTranscript({ conv, model, system, messages, sessionId, cwd, resume });
    conv.entries = transcript.entries.filter((entry) => !isSnapshot(entry));
    conv.sigs = messages.slice(0, transcript.covered).map((m) => m.sig);

    const env = buildClaudeEnv({
        ...(resume ? { CLAUDE_CODE_RESUME_INTERRUPTED_TURN: "1", CLAUDE_CODE_RESUME_PROMPT: RESUME_MARKER } : {}),
        ...envOverride,
    });
    const live = new LiveProcess(conv, { env, cwd, sessionId, hasTools: list.length > 0 });
    if (probe) lives.delete(live);
    conv.proc = live;
    try {
        let mcpServers = {};
        if (list.length) {
            await live.listen();
            mcpServers = {
                [TOOL_SERVER]: {
                    type: "stdio",
                    command: process.execPath,
                    args: [TOOL_SERVER_SCRIPT, toolsFile(list)],
                    env: { TABYBOT_TOOL_SOCKET: live.socketFile, TABYBOT_TOOL_TOKEN: live.token },
                },
            };
        }
        await loadQuery();
        live.start(
            {
                model,
                systemPrompt: system,
                tools: [],
                settingSources: [],
                strictMcpConfig: true,
                mcpServers,
                permissionMode: "dontAsk",
                allowedTools: list.length ? [`mcp__${TOOL_SERVER}`] : [],
                ...(EFFORT_LEVELS.includes(level) ? { effort: level } : {}),
            },
            transcript.entries,
        );
    } catch (err) {
        live.close();
        throw failure(null, String(err?.message || err), live.stderr);
    }
    return live;
}

export function claudeAgentComplete(args) {
    return requestWithRetry(args?.signal, () => completeWithAuthRetry(args), { attempts: args?.attempts });
}

async function completeWithAuthRetry(args) {
    try {
        return await completeOnce(args);
    } catch (err) {
        if (err?.code !== "CLAUDE_AUTH_REQUIRED" || args.signal?.aborted) throw err;
        await new Promise((resolve) => {
            const timer = setTimeout(resolve, AUTH_REFRESH_TIMEOUT_MS);
            const done = () => {
                clearTimeout(timer);
                resolve();
            };
            args.signal?.addEventListener("abort", done, { once: true });
            claudeInfo(args.envOverride).account.then(done, done);
        });
        throwIfAborted(args.signal);
        return completeOnce(args);
    }
}

async function completeOnce({
    model,
    messages,
    tools,
    tool_choice,
    stream = false,
    onTextDelta,
    signal,
    thinkingLevel,
    cacheKey,
    envOverride,
    onContextWindow,
}) {
    throwIfAborted(signal);

    const conv = conversation(cacheKey);
    conv.busy = true;
    try {
        if (tools?.length) conv.tools = tools;
        const list = toolList(tools?.length ? tools : conv.tools);
        const allowTools = Boolean(tools?.length) && tool_choice !== "none";
        const level = String(thinkingLevel || "").toLowerCase();

        const converted = toAnthropicMessages(sanitizeMessagesForApi(markToolObservations(messages)));
        const tail = converted.messages[converted.messages.length - 1];
        const key = sha(model, converted.system, list, level, envOverride || null);

        let live = conv.proc;
        let mode = live && conv.key === key ? live.accepts(converted.messages) : null;
        if (!mode) {
            live?.close();
            if (conv.key !== key) {
                conv.key = key;
                conv.entries = [];
                conv.sigs = [];
            }
            mode = tail.results.length ? "resume" : "prompt";
            live = await startLive(conv, {
                model,
                system: converted.system,
                messages: converted.messages,
                list,
                level,
                resume: mode === "resume",
                envOverride,
            });
            throwIfAborted(signal);
        }
        return await live.request({ mode, tail, allowTools, onTextDelta: stream ? onTextDelta : undefined, signal, onContextWindow });
    } catch (err) {
        if (signal?.aborted) conv.proc?.close();
        throw err;
    } finally {
        conv.busy = false;
        if (!cacheKey) conv.proc?.close();
    }
}

export async function claudeAgentPing({ cacheKey, model, messages, tools, thinkingLevel, signal, envOverride }) {
    const conv = cacheKey ? conversations.get(String(cacheKey)) : null;
    if (!conv || conv.busy || conv.proc?.current || conv.proc?.state === "tools") return null;
    const list = toolList(tools?.length ? tools : conv.tools);
    const level = String(thinkingLevel || "").toLowerCase();
    const converted = toAnthropicMessages(sanitizeMessagesForApi(markToolObservations(messages)));
    if (conv.key !== sha(model, converted.system, list, level, envOverride || null)) return null;
    const last = converted.messages.length - 1;
    const tail = converted.messages[last];
    if (tail.results.length || conv.sigs.length < last) return null;
    for (let i = 0; i < last; i += 1) if (conv.sigs[i] !== converted.messages[i].sig) return null;

    const probe = { ...newConversation(), key: conv.key, tools: conv.tools, entries: [...conv.entries], sigs: [...conv.sigs] };
    const live = await startLive(probe, {
        model,
        system: converted.system,
        messages: converted.messages,
        list,
        level,
        resume: false,
        envOverride,
        probe: true,
    });
    try {
        throwIfAborted(signal);
        const result = await live.request({ mode: "prompt", tail, allowTools: false, signal, probe: true });
        return result.usage || null;
    } finally {
        live.close();
    }
}

let info = null;

export function invalidateClaudeInfo() {
    info = null;
}

function emptyPrompt(until) {
    return { [Symbol.asyncIterator]: () => ({ next: () => until.then(() => ({ done: true, value: undefined })) }) };
}

async function readModels(run) {
    const models = [];
    for (const m of (await run.supportedModels()) || []) {
        if (!m?.value) continue;
        let contextWindow;
        try {
            await run.setModel(m.value);
            contextWindow = (await run.getContextUsage())?.maxTokens || undefined;
        } catch {
            // 모델을 바꿀 수 없으면 컨텍스트 크기 없이 넘어간다
        }
        models.push({ id: m.value, label: m.displayName || m.value, contextWindow, supportsVision: true });
    }
    return models;
}

function loadInfo(envOverride) {
    fs.mkdirSync(WORK_DIR, { recursive: true, mode: 0o700 });
    const abortController = new AbortController();
    let release;
    const idle = new Promise((resolve) => {
        release = resolve;
    });
    const run = loadQuery().then((query) =>
        query({
            prompt: emptyPrompt(idle),
            options: {
                tools: [],
                settingSources: [],
                strictMcpConfig: true,
                permissionMode: "dontAsk",
                persistSession: false,
                cwd: WORK_DIR,
                env: buildClaudeEnv(envOverride),
                abortController,
                stderr: () => {
                    // CLI 표준 에러는 쓰지 않는다
                },
            },
        }),
    );
    const account = run.then((r) => r.accountInfo());
    const models = account.then(
        () => run.then(readModels),
        () => run.then(readModels),
    );
    const record = { at: Date.now(), account, models };
    Promise.allSettled([account, models]).then((results) => {
        release();
        abortController.abort();
        if (info === record && results.some((result) => result.status === "rejected")) info = null;
    });
    return record;
}

function claudeInfo(envOverride) {
    if (envOverride) return loadInfo(envOverride);
    if (!info || Date.now() - info.at > INFO_TTL_MS) info = loadInfo();
    return info;
}

export function fetchClaudeModels({ envOverride } = {}) {
    return claudeInfo(envOverride).models;
}

export async function getClaudeAuthStatus({ envOverride } = {}) {
    try {
        const account = await claudeInfo(envOverride).account;
        const loggedIn = Boolean(account?.email || account?.subscriptionType || (account?.tokenSource && account.tokenSource !== "none"));
        return { loggedIn, email: account?.email || null, plan: account?.subscriptionType || null };
    } catch (err) {
        return { loggedIn: false, email: null, plan: null, error: String(err?.message || err) };
    }
}
