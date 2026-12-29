import crypto from "node:crypto";
import { WEB_PUSH_PATH } from "../paths.js";
import { readJsonFile, writeJsonAtomic } from "../atomic-file.js";
import { getConversationMeta } from "./conversations.js";
import { getAgent, getAgentByUuid } from "../agents-store.js";
import { getGroup } from "../groups-store.js";
import { loadUserConfig } from "../config-loader.js";
import { t as translate } from "../i18n.js";

const PUSH_FILE = WEB_PUSH_PATH;
const FOREGROUND_TTL_MS = 45_000;
const foreground = new Map();

function defaultStore() {
    return { version: 1, updatedAt: null, vapid: null, subscriptions: [] };
}

function readStore() {
    const raw = readJsonFile(PUSH_FILE, null, { label: "web-push" });
    if (!raw || typeof raw !== "object") return defaultStore();
    return {
        version: 1,
        updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : null,
        vapid: raw.vapid && typeof raw.vapid === "object" ? raw.vapid : null,
        subscriptions: Array.isArray(raw.subscriptions) ? raw.subscriptions.filter(isValidSub) : [],
    };
}

function writeStore(store) {
    store.version = 1;
    store.updatedAt = new Date().toISOString();
    writeJsonAtomic(PUSH_FILE, store, { mode: 0o600 });
}

function generateVapidKeys() {
    const curve = crypto.createECDH("prime256v1");
    curve.generateKeys();
    const pad = (buf, size) => (buf.length < size ? Buffer.concat([Buffer.alloc(size - buf.length), buf]) : buf);
    return { publicKey: pad(curve.getPublicKey(), 65).toString("base64url"), privateKey: pad(curve.getPrivateKey(), 32).toString("base64url") };
}

let webpush;

function loadKeys() {
    const store = readStore();
    if (store.vapid?.publicKey && store.vapid?.privateKey) return store.vapid;
    store.vapid = generateVapidKeys();
    writeStore(store);
    return store.vapid;
}

function subLabel(endpoint) {
    return crypto.createHash("sha256").update(String(endpoint)).digest("hex").slice(0, 8);
}

function isValidSub(sub) {
    return Boolean(sub && typeof sub.endpoint === "string" && sub.keys?.p256dh && sub.keys?.auth);
}

export function getVapidPublicKey() {
    return loadKeys().publicKey;
}

export function saveSubscription(sub) {
    if (!isValidSub(sub)) return false;
    const store = readStore();
    if (!store.vapid?.publicKey || !store.vapid?.privateKey) store.vapid = generateVapidKeys();
    const deviceId = typeof sub.deviceId === "string" ? sub.deviceId.slice(0, 64) : "";
    const next = {
        endpoint: sub.endpoint,
        keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth },
        updatedAt: new Date().toISOString(),
        ...(deviceId ? { deviceId } : {}),
    };
    store.subscriptions = store.subscriptions.filter((existing) => {
        if (existing.endpoint === next.endpoint) return false;
        if (deviceId && existing.deviceId === deviceId) {
            console.log(`[push] dropped stale ${subLabel(existing.endpoint)} device=${deviceId.slice(0, 8)}`);
            return false;
        }
        return true;
    });
    store.subscriptions.push(next);
    writeStore(store);
    console.log(`[push] subscribe ${subLabel(next.endpoint)}${deviceId ? ` device=${deviceId.slice(0, 8)}` : ""}`);
    return true;
}

export function removeAllSubscriptions() {
    const store = readStore();
    if (!store.subscriptions.length) return;
    store.subscriptions = [];
    writeStore(store);
}

export function removeSubscription(sub) {
    const endpoint = typeof sub === "string" ? sub : sub?.endpoint;
    if (!endpoint) return;
    const store = readStore();
    const next = store.subscriptions.filter((existing) => existing.endpoint !== endpoint);
    if (next.length === store.subscriptions.length) return;
    store.subscriptions = next;
    writeStore(store);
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
    const store = readStore();
    const now = Date.now();
    const kept = store.subscriptions.filter((sub) => {
        const legacy = !sub.deviceId;
        const age = now - (Date.parse(sub.updatedAt || "") || 0);
        if (age < (legacy ? LEGACY_STALE_MS : STALE_MS)) return true;
        console.log(`[push] pruned ${subLabel(sub.endpoint)} age=${Math.round(age / 3600000)}h${legacy ? " legacy" : ""}`);
        return false;
    });
    if (kept.length === store.subscriptions.length) return;
    store.subscriptions = kept;
    writeStore(store);
}

function listSubs() {
    return readStore().subscriptions;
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

function replyActions() {
    const lang = loadUserConfig().language || "en";
    return [{ action: "reply", title: translate("push_reply", lang) }];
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
            ...(event.conversationId ? { actions: replyActions() } : {}),
        };
    }
    if (event.type === "say") {
        const body = String(event.text || "").trim();
        if (!body || !event.conversationId) return null;
        return {
            title: eventTitle(event),
            body: body.slice(0, 180),
            tag: `turn-${event.conversationId}`,
            url: convUrl(event.conversationId),
            actions: replyActions(),
        };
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
            ...(event.conversationId ? { actions: replyActions() } : {}),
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
    webpush ??= await import("web-push");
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
    webpush ??= await import("web-push");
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
