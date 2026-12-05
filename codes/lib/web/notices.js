import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { USER_DIR } from "../paths.js";
import { writeJsonAtomic } from "../atomic-file.js";

const NOTICES_PATH = path.join(USER_DIR, "notices.json");
const MAX_NOTICES = 200;
const KEEP_FIELDS = {
    notice: ["level", "text", "conversationId", "action"],
    todo_due: ["title", "kind", "cron", "every", "at", "timezone", "text", "url"],
};

let cache = null;

function load() {
    if (cache) return cache;
    try {
        const raw = JSON.parse(fs.readFileSync(NOTICES_PATH, "utf8"));
        cache = Array.isArray(raw?.notices) ? raw.notices : [];
    } catch {
        cache = [];
    }
    return cache;
}

function save() {
    try {
        writeJsonAtomic(NOTICES_PATH, { notices: cache });
    } catch (err) {
        // 기록 실패가 알림 전달(SSE/푸시)을 막아서는 안 된다.
        console.warn("tabyBot: failed to save notices:", err?.message || err);
    }
}

export function isNoticeEvent(event) {
    return Boolean(event && Object.hasOwn(KEEP_FIELDS, event.type));
}

export function recordNotice(event) {
    const list = load();
    const entry = { id: crypto.randomBytes(8).toString("hex"), type: event.type, createdAt: new Date().toISOString(), read: false };
    for (const key of KEEP_FIELDS[event.type]) {
        if (event[key] !== undefined && event[key] !== null) entry[key === "at" ? "dueAt" : key] = event[key];
    }
    list.push(entry);
    if (list.length > MAX_NOTICES) list.splice(0, list.length - MAX_NOTICES);
    save();
    return entry;
}

export function listNotices() {
    const list = load();
    return { notices: [...list].reverse(), unread: list.filter((n) => !n.read).length };
}

export function markNoticesRead(ids = null) {
    const only = Array.isArray(ids) ? new Set(ids.map(String)) : null;
    let changed = false;
    for (const n of load()) {
        if (n.read || (only && !only.has(n.id))) continue;
        n.read = true;
        changed = true;
    }
    if (changed) save();
    return changed;
}

export function clearNotices() {
    if (!load().length) return false;
    cache = [];
    save();
    return true;
}
