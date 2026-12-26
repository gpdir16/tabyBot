import fs from "node:fs";
import { agentBackgroundEnabled, listAgents } from "../agents-store.js";
import { PROACTIVE_STATE_PATH } from "../paths.js";
import { getProactiveConfig } from "../self-improvement.js";
import { readStore } from "../todos/store/persist.js";
import { defaultTimeZone, isValidTimeZone } from "./time.js";

const HOUR = 60 * 60 * 1000;

function localHour(ms, timeZone) {
    const hour = Number(new Intl.DateTimeFormat("en-US", { timeZone, hour: "2-digit", hourCycle: "h23" }).format(new Date(ms)));
    return Number.isFinite(hour) ? hour % 24 : new Date(ms).getHours();
}

function activeWindow(candidate, startHour, endHour, timeZone) {
    let at = candidate;
    for (let i = 0; i < 3; i += 1) {
        const hour = localHour(at, timeZone);
        if (hour >= startHour && hour < endHour) return at;
        const add = hour >= endHour ? 24 - hour + startHour : startHour - hour;
        at += add * HOUR;
    }
    return at;
}

export function nextTodoRunFromItems(items, agents, sessionKey, now = Date.now()) {
    const byId = new Map(agents.map((a) => [a.id, a]));
    const agentUuids = new Set(agents.map((a) => a.uuid));
    let next = null;
    for (const item of items || []) {
        if (item?.status !== "open" || item.enabled === false) continue;
        if (!["at", "cron", "every"].includes(item.kind)) continue;
        const at = Date.parse(item.nextRunAt || "");
        if (!Number.isFinite(at) || at <= now) continue;
        const executorId = item.assigneeId || ((item.list || "user") === "user" ? null : item.list);
        const executor = executorId ? byId.get(executorId) : null;
        if (!executor?.uuid) continue;
        const conv = String(item.conversationId || "").trim();
        const target = conv && agentUuids.has(conv) ? conv : executor.uuid;
        if (target !== sessionKey) continue;
        if (next === null || at < next) next = at;
    }
    return next;
}

export function nextProactiveAtFrom({ agents, lastRunAt, config, sessionKey, now = Date.now() }) {
    if (!config || config.enabled === false) return null;
    const agent = (agents || []).find((a) => a.uuid === sessionKey);
    if (!agent || !agentBackgroundEnabled(agent)) return null;
    const intervalMs = Math.max(5, config.intervalMin || 360) * 60_000;
    const last = Number(lastRunAt?.[sessionKey]);
    const candidate = (Number.isFinite(last) && last > 0 ? last : now) + intervalMs;
    const timeZone = isValidTimeZone(config.timezone) ? config.timezone : defaultTimeZone();
    return activeWindow(candidate, config.activeStartHour ?? 8, config.activeEndHour ?? 23, timeZone);
}

function readProactiveLastRuns() {
    try {
        const raw = JSON.parse(fs.readFileSync(PROACTIVE_STATE_PATH, "utf8"));
        return raw?.lastRunAt && typeof raw.lastRunAt === "object" ? raw.lastRunAt : {};
    } catch {
        return {};
    }
}

export function nextScheduledRunAt(sessionKey, now = Date.now()) {
    if (!sessionKey) return null;
    const agents = listAgents();
    const todo = nextTodoRunFromItems(readStore().items, agents, sessionKey, now);
    const proactive = nextProactiveAtFrom({
        agents,
        lastRunAt: readProactiveLastRuns(),
        config: getProactiveConfig(),
        sessionKey,
        now,
    });
    if (todo == null) return proactive;
    if (proactive == null) return todo;
    return Math.min(todo, proactive);
}
