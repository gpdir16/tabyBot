import fs from "node:fs";
import path from "node:path";
import { SESSION_DIR } from "../../paths.js";
import { getAgentByUuid } from "../../agents-store.js";
import { groupDir, isGroupId, memberDir, parseMemberKey } from "../../groups-store.js";
import { readJsonFile, writeJsonAtomic } from "../../atomic-file.js";

const HISTORY_VERSION = 3;

const MANIFEST_VERSION = 1;

const manifestCache = new Map();

function readManifestCached(mPath) {
    let stat;
    try {
        stat = fs.statSync(mPath);
    } catch {
        manifestCache.delete(mPath);
        return null;
    }
    const hit = manifestCache.get(mPath);
    if (hit && hit.mtimeMs === stat.mtimeMs && hit.size === stat.size) return structuredClone(hit.value);
    const value = readJsonFile(mPath, null);
    if (value !== null) manifestCache.set(mPath, { mtimeMs: stat.mtimeMs, size: stat.size, value });
    return structuredClone(value);
}

function writeManifestCached(mPath, manifest) {
    manifestCache.delete(mPath);
    writeJsonAtomic(mPath, manifest);
}

export function conversationDir(chatId) {
    const agent = getAgentByUuid(chatId);
    if (agent?.uuid) return path.join(SESSION_DIR, agent.uuid);
    if (isGroupId(chatId)) return groupDir(chatId);
    const member = parseMemberKey(chatId);
    return member ? memberDir(member.groupId, member.agentUuid) : null;
}

function manifestPath(chatId) {
    const root = conversationDir(chatId);
    return root ? path.join(root, "manifest.json") : null;
}

function activeSessionPath(chatId) {
    const root = conversationDir(chatId);
    const manifest = loadManifest(chatId);
    if (!root || !manifest?.activeSessionId) return null;
    const entry = manifest.sessions?.find((s) => s.id === manifest.activeSessionId);
    if (!entry?.file) return null;
    return path.join(root, entry.file);
}

export function nextSessionId(manifest) {
    let max = 0;
    for (const entry of manifest.sessions || []) {
        const m = /^s(\d+)$/.exec(entry.id || "");
        if (m) max = Math.max(max, Number(m[1]));
    }
    return `s${String(max + 1).padStart(6, "0")}`;
}

export function sessionPayload({ sessionId, turns, extra = {} }) {
    return {
        version: HISTORY_VERSION,
        sessionId,
        turns: turns || [],
        ...extra,
    };
}

export function ensureManifest(chatId) {
    const root = conversationDir(chatId);
    const mPath = manifestPath(chatId);
    if (!root || !mPath) return null;
    let manifest = readManifestCached(mPath);
    if (manifest?.activeSessionId && Array.isArray(manifest.sessions) && manifest.sessions.length) {
        return manifest;
    }

    let maxSeq = 0;
    try {
        for (const name of fs.readdirSync(path.join(root, "sessions"))) {
            const m = /^s(\d+)\.json$/.exec(name);
            if (m) maxSeq = Math.max(maxSeq, Number(m[1]));
        }
    } catch {
        // sessions 디렉터리가 아직 없으면 첫 세션부터 시작한다.
    }
    const sessionId = `s${String(maxSeq + 1).padStart(6, "0")}`;
    const relFile = `sessions/${sessionId}.json`;
    const now = new Date().toISOString();

    writeJsonAtomic(path.join(root, relFile), sessionPayload({ sessionId, turns: [] }));
    manifest = {
        version: MANIFEST_VERSION,
        activeSessionId: sessionId,
        sessions: [
            {
                id: sessionId,
                file: relFile,
                startedAt: now,
                closedAt: null,
                kind: "active",
            },
        ],
    };
    writeManifestCached(mPath, manifest);
    return manifest;
}

export function loadManifest(chatId) {
    const mPath = manifestPath(chatId);
    if (!chatId || !mPath) return null;
    return readManifestCached(mPath);
}

export function saveManifest(chatId, manifest) {
    const mPath = manifestPath(chatId);
    if (!mPath) return;
    writeManifestCached(mPath, manifest);
}

export function readActiveSessionData(chatId) {
    if (!chatId) return { turns: [] };
    ensureManifest(chatId);
    const filePath = activeSessionPath(chatId);
    if (!filePath || !fs.existsSync(filePath)) {
        return { turns: [] };
    }
    const data = readJsonFile(filePath, {});
    return { turns: Array.isArray(data.turns) ? data.turns : [] };
}

export function writeActiveSessionData(chatId, turns) {
    if (!chatId) return;
    const root = conversationDir(chatId);
    const manifest = ensureManifest(chatId);
    const entry = manifest?.sessions.find((s) => s.id === manifest.activeSessionId);
    if (!root || !entry?.file) return;
    const filePath = path.join(root, entry.file);
    writeJsonAtomic(
        filePath,
        sessionPayload({
            sessionId: manifest.activeSessionId,
            turns,
        }),
        { pretty: false },
    );
}
