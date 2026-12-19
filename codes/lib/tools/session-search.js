import fs from "node:fs";
import path from "node:path";
import { SESSION_DIR } from "../paths.js";
import { findAgentByNameOrId, getAgent, getAgentByUuid, listAgents } from "../agents-store.js";
import { extractSessionTextLines } from "../agent/chat-history.js";
import { groupDir, groupsOfAgent, isGroupId, listGroups } from "../groups-store.js";

const DEFAULT_LIMIT = 15;
const MAX_LIMIT = 50;
const MAX_FILES = 200;
const SNIPPET_HALF = 80;
const READ_DEFAULT_TURNS = 10;
const READ_MAX_TURNS = 30;
const READ_MAX_CHARS = 30_000;
const SESSION_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

export const sessionSearchToolDefinitions = [
    {
        type: "function",
        function: {
            name: "session_search",
            description:
                "Search every archived session transcript (all agents, and group rooms) by keyword or regex. Returns matching user/assistant lines with the session id, plus agentId or groupId. Follow up with session_read for the full turns. Only conversation text is searched, not tool outputs.",
            parameters: {
                type: "object",
                properties: {
                    query: { type: "string", description: "Case-insensitive keyword, or a regex if it compiles" },
                    agent: { type: "string", description: "Limit to one agent by id or name, including the group rooms it is in (default: all)" },
                    limit: { type: "number", description: `Max matches (default ${DEFAULT_LIMIT}, max ${MAX_LIMIT})` },
                },
                required: ["query"],
            },
        },
    },
    {
        type: "function",
        function: {
            name: "session_read",
            description:
                "Read archived turns from a session transcript by session id. Defaults to this agent's sessions; pass agentId or groupId from a session_search match for another source. Use turn to page through long sessions.",
            parameters: {
                type: "object",
                properties: {
                    session: { type: "string", description: "Session id, for example s000004" },
                    agentId: { type: "string", description: "Agent id from a session_search match (default: this agent)" },
                    groupId: { type: "string", description: "Group id from a session_search match" },
                    turn: { type: "number", description: "First turn index to return (default 0)" },
                    limit: { type: "number", description: `Max turns to return (default ${READ_DEFAULT_TURNS}, max ${READ_MAX_TURNS})` },
                },
                required: ["session"],
            },
        },
    },
];

function buildMatcher(query) {
    try {
        const re = new RegExp(query, "i");
        return (text) => re.exec(text)?.index ?? -1;
    } catch {
        const needle = query.toLowerCase();
        return (text) => text.toLowerCase().indexOf(needle);
    }
}

function snippetAround(text, idx, queryLen) {
    const start = Math.max(0, idx - SNIPPET_HALF);
    const end = Math.min(text.length, idx + Math.max(queryLen, 1) + SNIPPET_HALF);
    return `${start > 0 ? "…" : ""}${text.slice(start, end).replace(/\s+/g, " ")}${end < text.length ? "…" : ""}`;
}

function searchSources(agentQuery) {
    let agents = listAgents();
    let groups = listGroups();
    if (agentQuery) {
        const found = getAgent(String(agentQuery).trim()) || findAgentByNameOrId(agentQuery);
        if (!found) return { error: `unknown agent: ${agentQuery}` };
        agents = [found];
        groups = groupsOfAgent(found.uuid);
    }
    return [
        ...agents.map((agent) => ({ agent: agent.name, agentId: agent.id, root: path.join(SESSION_DIR, agent.uuid) })),
        ...groups.map((group) => ({ agent: `group: ${group.name}`, agentId: null, groupId: group.id, root: groupDir(group.id) })),
    ];
}

export function executeSessionSearchTool(name, args, ctx = {}) {
    if (name === "session_read") return readSession(args, ctx);
    if (name !== "session_search") return { error: `Unknown tool: ${name}` };

    const query = String(args?.query || "").trim();
    if (!query) return { error: "query is required" };
    const limit = Math.min(Math.max(1, Number(args?.limit) || DEFAULT_LIMIT), MAX_LIMIT);

    const sources = searchSources(args?.agent);
    if (sources.error) return sources;

    const matches = [];
    let scannedFiles = 0;
    let hitLimit = false;

    outer: for (const source of sources) {
        const sessionsDir = path.join(source.root, "sessions");
        let files;
        try {
            files = fs
                .readdirSync(sessionsDir)
                .filter((f) => f.endsWith(".json"))
                .map((f) => ({ name: f, mtime: fs.statSync(path.join(sessionsDir, f)).mtimeMs }))
                .sort((a, b) => b.mtime - a.mtime);
        } catch {
            continue;
        }

        const matcher = buildMatcher(query);
        for (const file of files) {
            if (scannedFiles >= MAX_FILES) break outer;
            scannedFiles += 1;
            const abs = path.join(sessionsDir, file.name);
            let data;
            try {
                data = JSON.parse(fs.readFileSync(abs, "utf8"));
            } catch {
                continue;
            }
            for (const line of extractSessionTextLines(data?.turns)) {
                const idx = matcher(line.text);
                if (idx === -1) continue;
                matches.push({
                    agent: source.agent,
                    ...(source.agentId ? { agentId: source.agentId } : { groupId: source.groupId }),
                    session: data?.sessionId || file.name.replace(/\.json$/, ""),
                    at: line.at,
                    role: line.role,
                    ...(line.speaker ? { speaker: getAgentByUuid(line.speaker)?.name || "" } : {}),
                    snippet: snippetAround(line.text, idx, query.length),
                });
                if (matches.length >= limit) {
                    hitLimit = true;
                    break outer;
                }
            }
        }
    }

    return { matches, scannedFiles, truncated: hitLimit };
}

function sessionRoot({ agentId, groupId }, ctx) {
    if (groupId) {
        if (!isGroupId(groupId)) return { error: "unknown group" };
        return { root: groupDir(groupId), source: { groupId } };
    }
    const id = agentId || ctx.agentId;
    const agent = id ? getAgent(id) : null;
    if (!agent?.uuid) return { error: "unknown agent" };
    return { root: path.join(SESSION_DIR, agent.uuid), source: { agentId: agent.id } };
}

function turnLines(turn) {
    return extractSessionTextLines([turn]).map((line) => ({
        role: line.role,
        ...(line.speaker ? { speaker: getAgentByUuid(line.speaker)?.name || "" } : {}),
        ...(line.at ? { at: line.at } : {}),
        text: line.text,
    }));
}

function readSession(args, ctx) {
    const session = String(args?.session || "").trim();
    if (!SESSION_ID_RE.test(session)) return { error: "session id is required" };
    const resolved = sessionRoot({ agentId: args?.agentId, groupId: args?.groupId }, ctx);
    if (resolved.error) return resolved;
    const root = path.resolve(resolved.root);
    const filePath = path.resolve(root, "sessions", `${session}.json`);
    if (!filePath.startsWith(`${root}${path.sep}`) || !fs.existsSync(filePath)) {
        return { error: `Session not found: ${session}` };
    }
    let data;
    try {
        data = JSON.parse(fs.readFileSync(filePath, "utf8"));
    } catch {
        return { error: `Invalid session file: ${session}` };
    }
    const allTurns = Array.isArray(data?.turns) ? data.turns : [];
    const start = Math.max(0, Math.floor(Number(args?.turn) || 0));
    const limit = Math.min(Math.max(1, Math.floor(Number(args?.limit) || READ_DEFAULT_TURNS)), READ_MAX_TURNS);
    const turns = [];
    let chars = 0;
    let truncated = false;
    let nextTurn = null;
    for (let i = start; i < allTurns.length && turns.length < limit; i += 1) {
        const lines = turnLines(allTurns[i]);
        const block = JSON.stringify(lines);
        if (chars + block.length > READ_MAX_CHARS) {
            if (!turns.length) {
                const remaining = Math.max(0, READ_MAX_CHARS - chars);
                const clipped = lines.map((line) => ({
                    ...line,
                    text: line.text.length > remaining ? `${line.text.slice(0, remaining)}…` : line.text,
                }));
                turns.push({ index: i, at: allTurns[i]?.at || null, lines: clipped, truncated: true });
                nextTurn = i + 1;
            } else {
                nextTurn = i;
            }
            truncated = true;
            break;
        }
        chars += block.length;
        turns.push({ index: i, at: allTurns[i]?.at || null, lines });
        nextTurn = i + 1;
    }
    if (nextTurn != null && nextTurn >= allTurns.length) nextTurn = null;
    return {
        session,
        ...resolved.source,
        totalTurns: allTurns.length,
        turns,
        nextTurn,
        truncated,
    };
}
