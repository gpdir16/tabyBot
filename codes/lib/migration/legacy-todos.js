import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { defaultTimeZone } from "../scheduling/time.js";

const MAX_TITLE = 200;
const MAX_PROMPT = 4000;
const MAX_REASON = 500;
const SUGGEST_KINDS = new Set(["add", "edit", "delete"]);

function newId() {
    return crypto.randomBytes(6).toString("hex");
}

function clip(value, max) {
    if (value != null && typeof value === "object") return "";
    return String(value ?? "")
        .replace(/^[\s\u200B-\u200D\u2060\uFEFF\u00AD]+|[\s\u200B-\u200D\u2060\uFEFF\u00AD]+$/g, "")
        .slice(0, max);
}

function legacySuggestion(row, agentId) {
    return {
        id: row.id || newId(),
        kind: SUGGEST_KINDS.has(row.suggestionKind) ? row.suggestionKind : "add",
        targetId: row.targetId || null,
        agentId: row.createdBy === "agent" ? agentId : "",
        title: clip(row.title, MAX_TITLE),
        reason: clip(row.reason, MAX_REASON),
        patch: row.patch && typeof row.patch === "object" ? row.patch : null,
        cron: row.cron || "",
        every: row.every || "",
        at: row.at || "",
        timezone: row.timezone || "",
        prompt: clip(row.prompt, MAX_PROMPT),
        createdAt: row.createdAt || new Date().toISOString(),
    };
}

function legacyItem(row, agentId) {
    return {
        id: row.id || newId(),
        title: clip(row.title, MAX_TITLE),
        status: row.status === "done" ? "done" : "open",
        kind: row.kind || "none",
        cron: row.cron || "",
        every: row.every || "",
        at: row.at || "",
        timezone: row.timezone || defaultTimeZone(),
        prompt: clip(row.prompt, MAX_PROMPT),
        assigneeId: row.lane === "agent" ? agentId : row.assigneeId || null,
        offers: Array.isArray(row.offers) ? row.offers : [],
        nextRunAt: row.nextRunAt || null,
        lastRunAt: row.lastRunAt || null,
        lastDoneAt: row.lastDoneAt || null,
        lastNotifiedAt: row.lastNotifiedAt || null,
        createdBy: row.createdBy === "agent" ? "agent" : "user",
        createdAt: row.createdAt || new Date().toISOString(),
        updatedAt: row.updatedAt || row.createdAt || new Date().toISOString(),
    };
}

function readRows(filePath) {
    try {
        const raw = JSON.parse(fs.readFileSync(filePath, "utf8"));
        if (!raw || typeof raw !== "object" || !Array.isArray(raw.items)) return null;
        return raw.items;
    } catch {
        return null;
    }
}

export function legacyAgentTodosPlan(L) {
    if (!fs.existsSync(L.agentsDir) || fs.existsSync(L.todosJson) || fs.existsSync(path.join(L.userDir, "todos.json"))) {
        return { agents: [], store: { items: [], suggestions: [] } };
    }
    const agents = [];
    for (const entry of fs.readdirSync(L.agentsDir, { withFileTypes: true })) {
        if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
        const file = path.join(L.agentsDir, entry.name, "todos.json");
        const rows = readRows(file);
        if (rows) agents.push({ agentId: entry.name, file, rows });
    }
    agents.sort((a, b) => a.agentId.localeCompare(b.agentId));
    const items = [];
    const suggestions = [];
    const seenIds = new Set();
    for (const { agentId, rows } of agents) {
        for (const row of rows) {
            if (!row || typeof row !== "object") continue;
            if (row.id && seenIds.has(row.id)) continue;
            if (row.id) seenIds.add(row.id);
            if (row.lane === "suggestion") suggestions.push(legacySuggestion(row, agentId));
            else items.push(legacyItem(row, agentId));
        }
    }
    return {
        agents,
        store: { items, suggestions },
    };
}
