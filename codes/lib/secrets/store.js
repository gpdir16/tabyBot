import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { USER_DIR } from "../paths.js";
import { readJsonFile, writeFileAtomic, writeJsonAtomic } from "../atomic-file.js";

const SECRETS_FILE = path.join(USER_DIR, "secrets.json");
const SECRET_KEY_FILE = path.join(USER_DIR, ".secret-key");

const MAX_SECRET_LENGTH = 8192;
const MAX_NAME_LENGTH = 60;

export class SecretError extends Error {
    constructor(code) {
        super(code);
        this.code = code;
    }
}

let keyCache = null;

function loadKey() {
    if (keyCache) return keyCache;
    try {
        const hex = fs.readFileSync(SECRET_KEY_FILE, "utf8").trim();
        if (/^[0-9a-f]{64}$/.test(hex)) {
            keyCache = Buffer.from(hex, "hex");
            return keyCache;
        }
    } catch {
        // 키 파일이 아직 없으면 아래에서 새로 만든다
    }
    const key = crypto.randomBytes(32);
    writeFileAtomic(SECRET_KEY_FILE, `${key.toString("hex")}\n`, { mode: 0o600 });
    keyCache = key;
    return key;
}

function encrypt(plain) {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv("aes-256-gcm", loadKey(), iv);
    const data = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
    return { iv: iv.toString("base64"), tag: cipher.getAuthTag().toString("base64"), data: data.toString("base64") };
}

function decrypt(entry) {
    const decipher = crypto.createDecipheriv("aes-256-gcm", loadKey(), Buffer.from(entry.iv, "base64"));
    decipher.setAuthTag(Buffer.from(entry.tag, "base64"));
    return Buffer.concat([decipher.update(Buffer.from(entry.data, "base64")), decipher.final()]).toString("utf8");
}

function readStore() {
    const raw = readJsonFile(SECRETS_FILE, null, { label: "secrets.json" });
    const secrets = raw && typeof raw.secrets === "object" && raw.secrets && !Array.isArray(raw.secrets) ? raw.secrets : {};
    return { version: 2, secrets };
}

function writeStore(store) {
    writeJsonAtomic(SECRETS_FILE, store, { mode: 0o600 });
    valuesCache = null;
}

function normalizeName(value) {
    const name = String(value ?? "")
        .replace(/\s+/g, " ")
        .trim();
    if (!name || name.length > MAX_NAME_LENGTH) throw new SecretError("invalid_name");
    return name;
}

function validateValue(value) {
    if (typeof value !== "string" || value.includes("\0")) throw new SecretError("invalid_value");
    if (value.length === 0) throw new SecretError("invalid_value");
    if (value.length > MAX_SECRET_LENGTH) throw new SecretError("value_too_long");
}

function assertNameFree(store, name, exceptId) {
    const key = name.toLowerCase();
    for (const [id, e] of Object.entries(store.secrets)) {
        if (id !== exceptId && String(e?.name || "").toLowerCase() === key) throw new SecretError("name_exists");
    }
}

export function listSecrets() {
    return Object.entries(readStore().secrets)
        .map(([id, e]) => ({ id, name: e?.name || "", updatedAt: e?.updatedAt || null, ...(e?.once === true ? { once: true } : {}) }))
        .sort((a, b) => a.name.localeCompare(b.name));
}

export function findSecretIdByName(name) {
    const key = String(name ?? "")
        .replace(/\s+/g, " ")
        .trim()
        .toLowerCase();
    return listSecrets().find((s) => s.name.toLowerCase() === key)?.id || null;
}

export function createSecret({ name, value, once = false }) {
    const store = readStore();
    const cleanName = normalizeName(name);
    validateValue(value);
    assertNameFree(store, cleanName, null);
    const id = crypto.randomUUID();
    store.secrets[id] = { name: cleanName, ...encrypt(value), updatedAt: new Date().toISOString(), ...(once ? { once: true } : {}) };
    writeStore(store);
    return id;
}

export function updateSecret(id, { name, value }) {
    const store = readStore();
    const prev = store.secrets[id];
    if (!prev) throw new SecretError("not_found");
    const next = { ...prev, updatedAt: new Date().toISOString() };
    if (name !== undefined) {
        next.name = normalizeName(name);
        assertNameFree(store, next.name, id);
    }
    if (value !== undefined) {
        validateValue(value);
        Object.assign(next, encrypt(value));
    }
    store.secrets[id] = next;
    writeStore(store);
}

export function deleteOnceSecrets(ids = null) {
    const store = readStore();
    const only = ids ? new Set(ids) : null;
    let removed = 0;
    for (const [id, e] of Object.entries(store.secrets)) {
        if (e?.once !== true || (only && !only.has(id))) continue;
        delete store.secrets[id];
        removed += 1;
    }
    if (removed) writeStore(store);
    return removed;
}

export function deleteSecret(id) {
    const store = readStore();
    if (!Object.hasOwn(store.secrets, id)) return false;
    delete store.secrets[id];
    writeStore(store);
    return true;
}

let valuesCache = null;

export function getSecretValues() {
    if (valuesCache) return valuesCache;
    const out = [];
    for (const [id, e] of Object.entries(readStore().secrets)) {
        try {
            const value = decrypt(e);
            if (value) out.push({ id, name: e.name || "", value });
        } catch (err) {
            console.error(`tabyBot: cannot decrypt secret ${id}:`, err?.message || err);
        }
    }
    valuesCache = out;
    return out;
}

export function isSecretStorePath(resolvedPath) {
    if (!resolvedPath) return false;
    const p = path.resolve(resolvedPath);
    return p === SECRETS_FILE || p === SECRET_KEY_FILE || p.startsWith(`${SECRETS_FILE}.tmp-`) || p.startsWith(`${SECRET_KEY_FILE}.tmp-`);
}

export function commandTouchesSecretStore(command) {
    const text = String(command || "");
    return text.includes(SECRETS_FILE) || text.includes(SECRET_KEY_FILE) || /secrets\.json|\.secret-key/.test(text);
}
