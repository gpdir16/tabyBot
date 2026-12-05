import fs from "node:fs";
import path from "node:path";
import { writeFileAtomic } from "../atomic-file.js";
import { USER_DIR } from "../paths.js";

export const USER_OWNER = "user";

const LEDGER_FILE = path.join(USER_DIR, "camofox", "tabs.json");
const SAVE_DELAY_MS = 400;

let ledger = null;
let saveTimer = null;
let fileMtime = 0;

function normalizeOwner(owner) {
    const value = String(owner || "");
    return /^agent:[\w-]+$/.test(value) ? value : USER_OWNER;
}

function mtimeMs() {
    try {
        return fs.statSync(LEDGER_FILE).mtimeMs;
    } catch {
        return 0;
    }
}

function readFromDisk() {
    const map = new Map();
    try {
        const raw = JSON.parse(fs.readFileSync(LEDGER_FILE, "utf8"));
        const stored = raw && typeof raw === "object" && raw.tabs && typeof raw.tabs === "object" ? raw.tabs : {};
        for (const [tabId, entry] of Object.entries(stored)) {
            if (!entry || typeof entry !== "object") continue;
            map.set(String(tabId), {
                owner: normalizeOwner(entry.owner),
                openedAt: Math.max(0, Number(entry.openedAt) || 0),
                lastUsedAt: Math.max(0, Number(entry.lastUsedAt) || 0),
            });
        }
    } catch {
        // 장부가 없거나 깨졌으면 빈 장부로 시작한다
    }
    return map;
}

function load() {
    if (!ledger) {
        ledger = readFromDisk();
        fileMtime = mtimeMs();
        return ledger;
    }
    const m = mtimeMs();
    if (m !== fileMtime) {
        for (const [tabId, entry] of readFromDisk()) ledger.set(tabId, entry);
        fileMtime = m;
    }
    return ledger;
}

export function flush() {
    if (!ledger) return;
    const sorted = [...ledger].sort(([a], [b]) => a.localeCompare(b));
    const body = { version: 1, tabs: Object.fromEntries(sorted) };
    try {
        writeFileAtomic(LEDGER_FILE, `${JSON.stringify(body, null, 2)}\n`);
        fileMtime = mtimeMs();
    } catch {
        // 소유자 표시용이라 저장하지 못해도 브라우징은 계속된다
    }
}

function saveSoon() {
    if (saveTimer) return;
    saveTimer = setTimeout(() => {
        saveTimer = null;
        flush();
    }, SAVE_DELAY_MS);
    saveTimer.unref?.();
}

function saveNow() {
    if (saveTimer) {
        clearTimeout(saveTimer);
        saveTimer = null;
    }
    flush();
}

process.once("exit", flush);

export function agentOwner(agentId) {
    return agentId ? `agent:${agentId}` : USER_OWNER;
}

export function agentIdOf(owner) {
    const m = /^agent:(.+)$/.exec(normalizeOwner(owner));
    return m ? m[1] : "";
}

export function ownerOf(tabId) {
    return load().get(String(tabId))?.owner || USER_OWNER;
}

export function setOwner(tabId, owner, at = Date.now()) {
    const id = String(tabId || "");
    if (!id) return;
    const key = normalizeOwner(owner);
    const prev = load().get(id);
    if (prev) {
        prev.lastUsedAt = Math.max(prev.lastUsedAt, at);
        saveSoon();
        return;
    }
    load().set(id, { owner: key, openedAt: at, lastUsedAt: at });
    saveSoon();
}

export function touch(tabId, at = Date.now()) {
    const entry = load().get(String(tabId || ""));
    if (!entry) {
        setOwner(tabId, USER_OWNER, at);
        return;
    }
    entry.lastUsedAt = Math.max(entry.lastUsedAt, at);
    saveSoon();
}

export function lastTabOf(owner) {
    const key = normalizeOwner(owner);
    let best = "";
    let bestAt = -1;
    for (const [tabId, entry] of load()) {
        if (entry.owner !== key || entry.lastUsedAt <= bestAt) continue;
        best = tabId;
        bestAt = entry.lastUsedAt;
    }
    return best;
}

export function entryOf(tabId) {
    return load().get(String(tabId || "")) || null;
}

export function forgetTab(tabId) {
    if (!load().delete(String(tabId || ""))) return;
    saveNow();
}

export function reconcile(openTabIds, at = Date.now()) {
    const alive = new Set(openTabIds.map(String));
    let changed = false;
    for (const tabId of [...load().keys()]) {
        if (alive.has(tabId)) continue;
        load().delete(tabId);
        changed = true;
    }
    for (const tabId of alive) {
        if (load().has(tabId)) continue;
        load().set(tabId, { owner: USER_OWNER, openedAt: at, lastUsedAt: at });
        changed = true;
    }
    if (changed) saveSoon();
}

export function clear() {
    load().clear();
    saveNow();
}
