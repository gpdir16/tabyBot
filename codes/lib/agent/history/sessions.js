import fs from "node:fs";
import path from "node:path";
import { readJsonFile, writeJsonAtomic } from "../../atomic-file.js";
import {
    conversationDir,
    ensureManifest,
    loadManifest,
    nextSessionId,
    readActiveSessionData,
    saveManifest,
    sessionPayload,
    writeActiveSessionData,
} from "./files.js";
import {
    PENDING_USER_PREFIX,
    isInternalStoredMessage,
    isScheduledTurnText,
    isSilentMarkedText,
    stripAttachedFiles,
    stripMessageBreaks,
} from "./messages.js";

export function loadChatHistory(chatId) {
    return readActiveSessionData(chatId).turns;
}

export function loadFullChatHistory(chatId) {
    const archived = listArchivedSessionFiles(chatId)
        .slice()
        .sort((a, b) => String(a.startedAt || "").localeCompare(String(b.startedAt || "")));
    const turns = [];
    const seen = new Set();
    const pushAll = (list) => {
        for (const t of list || []) {
            const key = JSON.stringify(t);
            if (seen.has(key)) continue;
            seen.add(key);
            turns.push(t);
        }
    };
    for (const s of archived) pushAll(readJsonFile(s.absolutePath, {}).turns);
    pushAll(loadChatHistory(chatId));
    return turns;
}

export function replaceChatHistory(chatId, turns) {
    if (!chatId) return;
    writeActiveSessionData(chatId, turns);
}

export function compressedSummaryTurn(summary) {
    return {
        at: new Date().toISOString(),
        messages: [
            {
                role: "system",
                content: `## Earlier conversation (compressed summary of your own past context, not a user message)\n\n${summary.trim()}`,
            },
        ],
    };
}

export function replaceChatHistoryAfterCompression(chatId, recentTurns, summary, { reason = "context_compression" } = {}) {
    if (!chatId) return null;
    const root = conversationDir(chatId);
    const manifest = ensureManifest(chatId);
    if (!root || !manifest) return null;
    const oldId = manifest.activeSessionId;
    const now = new Date().toISOString();

    const oldEntry = manifest.sessions.find((s) => s.id === oldId);
    if (oldEntry) {
        oldEntry.closedAt = now;
        oldEntry.kind = "archived";
        oldEntry.archiveReason = reason;
    }

    const summaryTurn = summary?.trim() ? [{ ...compressedSummaryTurn(summary), at: now }] : [];
    const cleanRecentTurns = recentTurns.filter(
        (t) =>
            !Array.isArray(t?.messages) ||
            !t.messages.some((m) => m?.role === "system" && typeof m?.content === "string" && m.content.includes("compressed summary")),
    );
    const turns = [...summaryTurn, ...cleanRecentTurns];

    const newId = nextSessionId(manifest);
    const relFile = `sessions/${newId}.json`;
    writeJsonAtomic(
        path.join(root, relFile),
        sessionPayload({
            sessionId: newId,
            turns,
            extra: {
                parentSessionId: oldId,
                compressedFromSessionId: oldId,
                compressedAt: now,
            },
        }),
        { pretty: false },
    );

    manifest.sessions.push({
        id: newId,
        file: relFile,
        startedAt: now,
        closedAt: null,
        kind: "active",
        parentSessionId: oldId,
        compressedFromSessionId: oldId,
    });
    manifest.activeSessionId = newId;
    manifest.lastCompressedAt = now;
    saveManifest(chatId, manifest);

    console.log(`tabyBot: archived session ${oldId}, active session is now ${newId} (${turns.length} turns including compressed summary)`);
    return { archivedSessionId: oldId, activeSessionId: newId, sessionFile: relFile };
}

export function extractSessionTextLines(turns) {
    const lines = [];
    for (const turn of turns || []) {
        for (const m of turn?.messages || []) {
            if (m?.role !== "user" && m?.role !== "assistant") continue;
            if (typeof m.content !== "string") continue;
            if (isInternalStoredMessage(m)) continue;
            let text = m.content;
            if (m.role === "assistant") {
                if (isSilentMarkedText(text)) continue;
                text = stripMessageBreaks(text);
            } else {
                if (isScheduledTurnText(text)) continue;
                if (text.startsWith(PENDING_USER_PREFIX)) text = text.slice(PENDING_USER_PREFIX.length).trim();
                text = stripAttachedFiles(text);
            }
            text = text.trim();
            if (text) lines.push({ role: m.role, at: turn.at || null, text, ...(turn.speaker ? { speaker: turn.speaker } : {}) });
        }
    }
    return lines;
}

function listArchivedSessionFiles(chatId) {
    const manifest = loadManifest(chatId);
    const root = conversationDir(chatId);
    if (!manifest?.sessions?.length || !root) return [];
    const activeId = manifest.activeSessionId;
    return manifest.sessions
        .filter((s) => s.id !== activeId)
        .map((s) => ({
            ...s,
            absolutePath: path.join(root, s.file),
        }))
        .sort((a, b) => String(b.startedAt || "").localeCompare(String(a.startedAt || "")));
}

const PAST_SESSIONS_PROMPT_LIMIT = 4;
const turnCountCache = new Map();

function archivedTurnCount(filePath) {
    let stat;
    try {
        stat = fs.statSync(filePath);
    } catch {
        return 0;
    }
    const hit = turnCountCache.get(filePath);
    if (hit && hit.mtimeMs === stat.mtimeMs && hit.size === stat.size) return hit.count;
    const data = readJsonFile(filePath, {});
    const count = Array.isArray(data.turns) ? data.turns.length : 0;
    turnCountCache.set(filePath, { mtimeMs: stat.mtimeMs, size: stat.size, count });
    return count;
}

export function formatPastSessionsForPrompt(chatId) {
    if (!chatId) return "- (none archived)";
    const archived = listArchivedSessionFiles(chatId).slice(0, PAST_SESSIONS_PROMPT_LIMIT);
    if (!archived.length) return "- (none archived)";

    return archived
        .map((s) => {
            const turnCount = archivedTurnCount(s.absolutePath);
            const parts = [`session ${s.id}`, `${turnCount} turns`];
            if (s.archiveReason === "context_compression") parts.push("archived before context compression");
            if (s.archiveReason === "manual_restart") parts.push("ended when the user restarted the session");
            if (s.closedAt) parts.push(`closed ${s.closedAt}`);
            return `- ${parts.join(", ")}`;
        })
        .join("\n");
}
