import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { USER_DIR } from "../paths.js";
import { writeJsonAtomic } from "../atomic-file.js";
import { getConversationMeta } from "./conversations.js";
import { getAgent, getAgentByUuid } from "../agents-store.js";
import { getGroup } from "../groups-store.js";

const DIR = path.join(USER_DIR, "web-push");
const KEYS_FILE = path.join(DIR, "vapid.json");
const SUBS_DIR = path.join(DIR, "subs");

const FOREGROUND_TTL_MS = 45_000;
const foreground = new Map();

function ensureDir(dir) {
    fs.mkdirSync(dir, { recursive: true });
}

function generateVapidKeys() {
    const curve = crypto.createECDH("prime256v1");
    curve.generateKeys();
    const pad = (buf, size) => (buf.length < size ? Buffer.concat([Buffer.alloc(size - buf.length), buf]) : buf);
    return { publicKey: pad(curve.getPublicKey(), 65).toString("base64url"), privateKey: pad(curve.getPrivateKey(), 32).toString("base64url") };
}

let webpush;

function loadKeys() {
    try {
        const raw = JSON.parse(fs.readFileSync(KEYS_FILE, "utf8"));
        if (raw?.publicKey && raw?.privateKey) return raw;
    } catch {
        // 없거나 깨졌으면 새로 만든다
    }
    ensureDir(DIR);
    const keys = generateVapidKeys();
    writeJsonAtomic(KEYS_FILE, keys, { mode: 0o600 });
    return keys;
}

function subPath(endpoint) {
    const hash = crypto.createHash("sha256").update(String(endpoint)).digest("hex").slice(0, 24);
    return path.join(SUBS_DIR, `${hash}.json`);
}

function subLabel(endpoint) {
    return crypto.createHash("sha256").update(String(endpoint)).digest("hex").slice(0, 8);
}

function subFiles() {
    try {
        return fs.readdirSync(SUBS_DIR).filter((f) => f.endsWith(".json"));
    } catch {
        return []; // 구독이 하나도 없음
    }
}

function isValidSub(sub) {
    return Boolean(sub && typeof sub.endpoint === "string" && sub.keys?.p256dh && sub.keys?.auth);
}

export function getVapidPublicKey() {
    return loadKeys().publicKey;
}

export function saveSubscription(sub) {
    if (!isValidSub(sub)) return false;
    ensureDir(SUBS_DIR);
    const deviceId = typeof sub.deviceId === "string" ? sub.deviceId.slice(0, 64) : "";
    const file = subPath(sub.endpoint);
    writeJsonAtomic(file, { endpoint: sub.endpoint, keys: sub.keys, ...(deviceId ? { deviceId } : {}) });
    console.log(`[push] subscribe ${subLabel(sub.endpoint)}${deviceId ? ` device=${deviceId.slice(0, 8)}` : ""}`);
    if (deviceId) dropOtherSubs(deviceId, file);
    return true;
}

function dropOtherSubs(deviceId, keepFile) {
    for (const name of subFiles()) {
        const file = path.join(SUBS_DIR, name);
        if (file === keepFile) continue;
        try {
            if (JSON.parse(fs.readFileSync(file, "utf8"))?.deviceId !== deviceId) continue;
        } catch {
            continue; // 깨진 파일은 건드리지 않는다
        }
        try {
            fs.unlinkSync(file);
            console.log(`[push] dropped stale ${name.slice(0, 8)} device=${deviceId.slice(0, 8)}`);
        } catch {
            // 이미 없으면 무시
        }
    }
}

export function removeAllSubscriptions() {
    for (const name of subFiles()) {
        try {
            fs.unlinkSync(path.join(SUBS_DIR, name));
        } catch {
            // 이미 없으면 무시
        }
    }
}

export function removeSubscription(sub) {
    const endpoint = typeof sub === "string" ? sub : sub?.endpoint;
    if (!endpoint) return;
    try {
        fs.unlinkSync(subPath(endpoint));
    } catch {
        // 이미 없으면 무시
    }
}

export function setForeground(endpoint, clientId, visible) {
    if (typeof endpoint !== "string" || !endpoint || typeof clientId !== "string" || !clientId) return false;
    let tabs = foreground.get(endpoint);
    const was = Boolean(tabs?.size);
    if (visible) {
        if (!tabs) {
            tabs = new Map();
            foreground.set(endpoint, tabs);
        }
        tabs.set(clientId, Date.now() + FOREGROUND_TTL_MS);
    } else if (tabs) {
        tabs.delete(clientId);
        if (!tabs.size) foreground.delete(endpoint);
    }
    const is = Boolean(foreground.get(endpoint)?.size);
    if (was !== is) console.log(`[push] ${subLabel(endpoint)} ${is ? "foreground on" : "foreground off"}`);
    return true;
}

function isForeground(endpoint) {
    const tabs = foreground.get(endpoint);
    if (!tabs) return false;
    const now = Date.now();
    for (const [id, until] of tabs) if (until <= now) tabs.delete(id);
    if (!tabs.size) foreground.delete(endpoint);
    return tabs.size > 0;
}

const STALE_MS = 30 * 24 * 60 * 60 * 1000;
const LEGACY_STALE_MS = 24 * 60 * 60 * 1000;

export function pruneStaleSubs() {
    const now = Date.now();
    for (const name of subFiles()) {
        const file = path.join(SUBS_DIR, name);
        let legacy;
        let age;
        try {
            legacy = !JSON.parse(fs.readFileSync(file, "utf8"))?.deviceId;
            age = now - fs.statSync(file).mtimeMs;
        } catch {
            continue; // 읽을 수 없는 파일은 건드리지 않는다
        }
        if (age < (legacy ? LEGACY_STALE_MS : STALE_MS)) continue;
        try {
            fs.unlinkSync(file);
            console.log(`[push] pruned ${name.slice(0, 8)} age=${Math.round(age / 3600000)}h${legacy ? " legacy" : ""}`);
        } catch {
            // 이미 없으면 무시
        }
    }
}

function listSubs() {
    return subFiles()
        .map((f) => {
            try {
                return JSON.parse(fs.readFileSync(path.join(SUBS_DIR, f), "utf8"));
            } catch {
                return null;
            }
        })
        .filter(isValidSub);
}

function eventTitle(event) {
    const id = event.conversationId;
    if (!id) return "tabyBot";
    const group = getGroup(id);
    if (group) {
        const speaker = getAgentByUuid(event.speaker)?.name;
        return speaker ? `${speaker} (${group.name})` : group.name;
    }
    const meta = getConversationMeta(id);
    const agent = getAgent(meta?.agentId) || getAgentByUuid(id);
    return agent?.name || "tabyBot";
}

function convUrl(id) {
    return id ? `/a/${id}` : "/";
}

function payloadFor(event) {
    if (!event || typeof event !== "object") return null;
    if (event.type === "notice") {
        if (event.conversationId) return null;
        return { title: "tabyBot", body: String(event.text || "").slice(0, 180), tag: "notice", url: "/" };
    }
    if (event.type === "ask") {
        return {
            title: eventTitle(event),
            body: String(event.question || "").slice(0, 180),
            tag: `ask-${event.askId || ""}`,
            url: convUrl(event.conversationId),
        };
    }
    if (event.type === "say") {
        const body = String(event.text || "").trim();
        if (!body || !event.conversationId) return null;
        return { title: eventTitle(event), body: body.slice(0, 180), tag: `turn-${event.conversationId}`, url: convUrl(event.conversationId) };
    }
    if (event.type === "turn_done") {
        if (event.stopped || event.silent) return null;
        const body = String(event.text || event.error?.detail || "").trim();
        if (!body) return null;
        return {
            title: eventTitle(event),
            body: body.slice(0, 180),
            tag: `turn-${event.conversationId || ""}`,
            url: convUrl(event.conversationId),
        };
    }
    if (event.type === "todo_due") {
        const body = [event.title || event.text || ""]
            .map((s) => String(s).trim())
            .filter(Boolean)
            .join(", ")
            .slice(0, 180);
        return {
            title: eventTitle(event) || "tabyBot",
            body,
            tag: `todo-${event.url || event.agentId || event.title || ""}`,
            url: event.url || "/",
        };
    }
    return null;
}

export async function sendTest(endpoint) {
    const sub = listSubs().find((s) => s.endpoint === endpoint);
    if (!sub) {
        console.log(`[push] test missing ${subLabel(endpoint)}`);
        return { sent: false, status: 0, tag: "", reason: "no_subscription" };
    }
    const tag = `push-test-${crypto.randomBytes(4).toString("hex")}`;
    const keys = loadKeys();
    webpush ??= (await import("web-push")).default;
    try {
        const res = await webpush.sendNotification(sub, JSON.stringify({ title: "tabyBot", body: "테스트 알림", tag, url: "/" }), {
            vapidDetails: { subject: "https://github.com/gpdir16/tabyBot", publicKey: keys.publicKey, privateKey: keys.privateKey },
            TTL: 60,
        });
        const status = res?.statusCode || 0;
        console.log(`[push] test ${subLabel(sub.endpoint)} status=${status}`);
        return { sent: true, status, tag, reason: "" };
    } catch (err) {
        const status = err?.statusCode || 0;
        if (status === 404 || status === 410 || status === 401 || status === 403) removeSubscription(sub);
        console.log(`[push] test failed ${subLabel(sub.endpoint)} status=${status || "?"} ${err?.message || err}`);
        return { sent: false, status, tag: "", reason: String(err?.message || err).slice(0, 120) };
    }
}

export async function maybePush(event) {
    const payload = payloadFor(event);
    if (!payload) return;

    const all = listSubs();
    const subs = all.filter((sub) => !isForeground(sub.endpoint));
    if (!subs.length) return;
    const keys = loadKeys();
    webpush ??= (await import("web-push")).default;
    const body = JSON.stringify(payload);
    const opts = {
        vapidDetails: {
            subject: "https://github.com/gpdir16/tabyBot",
            publicKey: keys.publicKey,
            privateKey: keys.privateKey,
        },
        TTL: 60 * 30,
    };

    const results = await Promise.all(
        subs.map(async (sub) => {
            try {
                await webpush.sendNotification(sub, body, opts);
                return true;
            } catch (err) {
                const status = err?.statusCode;
                if (status === 404 || status === 410 || status === 401 || status === 403) {
                    removeSubscription(sub);
                    console.log(`[push] dropped ${subLabel(sub.endpoint)} status=${status}`);
                } else {
                    console.warn("[push] send failed:", status || "", err?.message || err);
                }
                return false;
            }
        }),
    );
    const sent = results.filter(Boolean).length;
    const skipped = all.length - subs.length;
    console.log(`[push] ${payload.tag}: sent ${sent}/${subs.length}${skipped ? ` (foreground ${skipped})` : ""}`);
}
