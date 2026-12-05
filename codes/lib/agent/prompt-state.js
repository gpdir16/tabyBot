import crypto from "node:crypto";
import path from "node:path";
import { readJsonFile, writeJsonAtomic } from "../atomic-file.js";
import { conversationDir, loadManifest } from "./history/files.js";
import { VOLATILE_PROMPT_SECTIONS } from "./prompt-sections.js";

const BASE_FILE = "prompt-base.json";

export function pickVolatileVars(vars) {
    const out = {};
    for (const { key } of VOLATILE_PROMPT_SECTIONS) out[key] = String(vars[key] ?? "");
    return out;
}

function coversAllSections(vars) {
    return Boolean(vars) && typeof vars === "object" && VOLATILE_PROMPT_SECTIONS.every(({ key }) => typeof vars[key] === "string");
}

const sessionBases = new Map();

function savedBase(filePath, sessionId) {
    const saved = readJsonFile(filePath, null);
    if (saved?.sessionId === sessionId && typeof saved.id === "string" && coversAllSections(saved.vars)) return saved;
    return null;
}

export function baseForSession(sessionId, filePath, currentVars) {
    if (!sessionId || !filePath) return null;
    const cached = sessionBases.get(filePath);
    if (cached?.sessionId === sessionId) return cached;
    const saved = savedBase(filePath, sessionId);
    const base = saved || { sessionId, id: crypto.randomUUID(), at: new Date().toISOString(), vars: pickVolatileVars(currentVars) };
    sessionBases.set(filePath, base);
    if (!saved) {
        try {
            writeJsonAtomic(filePath, base);
        } catch (err) {
            console.warn(`tabyBot: prompt base save failed: ${err?.message || err}`);
        }
    }
    return base;
}

function loadOrCreateBase(chatId, currentVars) {
    const root = conversationDir(chatId);
    const sessionId = loadManifest(chatId)?.activeSessionId;
    if (!root || !sessionId) return null;
    return baseForSession(sessionId, path.join(root, BASE_FILE), currentVars);
}

function knownVars(base, historyMessages) {
    const known = { ...base.vars };
    for (const m of historyMessages) {
        const update = m?.role === "user" ? m.stateUpdate : null;
        if (update?.base !== base.id || !update.vars || typeof update.vars !== "object") continue;
        Object.assign(known, update.vars);
    }
    return known;
}

export function resolvePromptState(chatId, currentVars, historyMessages) {
    const base = chatId ? loadOrCreateBase(chatId, currentVars) : null;
    if (!base) return { systemVars: currentVars, stateUpdate: null };

    const known = knownVars(base, historyMessages);
    const changed = {};
    for (const { key } of VOLATILE_PROMPT_SECTIONS) {
        if (String(known[key] ?? "") !== currentVars[key]) changed[key] = currentVars[key];
    }
    const systemVars = { ...currentVars, ...base.vars };
    return { systemVars, stateUpdate: Object.keys(changed).length ? { base: base.id, vars: changed } : null };
}
