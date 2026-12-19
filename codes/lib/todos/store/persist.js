import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { TODOS_PATH } from "../../paths.js";
import { writeJsonAtomic } from "../../atomic-file.js";

export const MAX_ITEMS = 80;
export const MAX_RUNS = 20;
export const MAX_TITLE = 200;
export const MAX_PROMPT = 4000;
export const MAX_REASON = 500;
export const MAX_SUGGESTIONS = 50;
export const STATUSES = new Set(["open", "done"]);
export const SUGGEST_KINDS = new Set(["add", "edit", "delete"]);

export function newId() {
    return crypto.randomBytes(6).toString("hex");
}

export function clip(value, max) {
    if (value != null && typeof value === "object") return "";
    return String(value ?? "")
        .replace(/^[\s\u200B-\u200D\u2060\uFEFF\u00AD]+|[\s\u200B-\u200D\u2060\uFEFF\u00AD]+$/g, "")
        .slice(0, max);
}

const STORE_PATH = TODOS_PATH;

function defaultStore() {
    return { items: [], suggestions: [] };
}

export let lastRecovery = null;

let corruptBackupPath = null;

export function readStore() {
    if (!fs.existsSync(STORE_PATH)) return defaultStore();
    try {
        const data = JSON.parse(fs.readFileSync(STORE_PATH, "utf8"));
        return {
            items: Array.isArray(data.items) ? data.items : [],
            suggestions: Array.isArray(data.suggestions) ? data.suggestions : [],
        };
    } catch {
        try {
            if (!corruptBackupPath) {
                corruptBackupPath = `${STORE_PATH}.corrupt-${Date.now()}.bak`;
                fs.copyFileSync(STORE_PATH, corruptBackupPath);
            }
            lastRecovery = { at: new Date().toISOString(), backup: path.basename(corruptBackupPath) };
        } catch {
            lastRecovery = { at: new Date().toISOString(), backup: "" };
        }
        return defaultStore();
    }
}

export function writeStore(store) {
    writeJsonAtomic(STORE_PATH, store);
}

export function openCount(store, list = "user") {
    return store.items.filter((row) => row.status === "open" && (row.list || "user") === list).length;
}
