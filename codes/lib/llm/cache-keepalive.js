import fs from "node:fs";
import path from "node:path";
import { CONFIG_DIR, CACHE_KEEPALIVE_PATH, SESSION_DIR } from "../paths.js";
import { readJsonFile, writeJsonAtomic } from "../atomic-file.js";
import { getMergedProvider, loadUserConfig } from "../config-loader.js";
import { cachedCacheReadRatio } from "./models.js";
import { recordUsage } from "./usage-log.js";
import { nextScheduledRunAt } from "../scheduling/upcoming.js";

const STATS_FILE = CACHE_KEEPALIVE_PATH;
const PATTERN_FILE = path.join(CONFIG_DIR, "cache-keepalive-pattern.json");
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const MIN_TTL_MS = 3 * MINUTE;
const MAX_TTL_MS = 24 * HOUR;
const PROBE_GROWTH = 1.5;
const MAX_PROBE_MS = 6 * HOUR;
const PROBE_BLOCK_MS = 3 * 24 * HOUR;
const CACHE_HIT_SHARE = 0.8;
const MIN_PROMPT_TOKENS = 2048;
const MAX_TOOL_WAIT_MS = 2 * HOUR;
const HORIZON_MS = 7 * 24 * HOUR;
const PING_TIMEOUT_MS = 2 * MINUTE;
const MAX_ENTRIES = 30;
const MAX_GAPS = 3000;
const MAX_OPEN = 500;
const OPEN_EXPIRE_MS = 30 * 24 * HOUR;
const PRIOR_WEIGHT = 10;
const BASE_HALF = 100;
const CUSTOM_DEFAULT = { ttlMinutes: 60, keepHours: 3 };
const SMOOTH_FROM_MS = MINUTE;
const SMOOTH_RATIO = 1.25;
const PING_TEXT = ".";

function profileOf(provider) {
    if (!provider) return null;
    switch (provider.type) {
        case "claude-agent-sdk":
            return { ttlMs: HOUR, read: 0.1, miss: 2, missShort: 1.25 };
        case "codex-oauth":
            return { ttlMs: 5 * MINUTE, read: 0.1, miss: 1 };
        case "grok-oauth":
            return { ttlMs: 5 * MINUTE, read: 0.25, miss: 1 };
        case "github-copilot-oauth":
            return null;
        default:
            break;
    }
    if (/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/.test(provider.baseURL || "")) return null;
    if (/^https:\/\/api\.openai\.com\//.test(provider.baseURL || "")) return { ttlMs: 30 * MINUTE, read: 0.1, miss: 1 };
    const ratio = cachedCacheReadRatio(provider);
    return { ttlMs: 5 * MINUTE, read: ratio ?? 0.25, miss: 1 };
}

const clampNumber = (value, min, max, fallback) => {
    const n = Number(value);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
};

function cacheKeepAliveSettings(provider, config = loadUserConfig()) {
    const all = config.cacheKeepAlive || {};
    const raw = (provider.presetUid && all[provider.presetUid]) ?? all[provider.id || "default"];
    if (raw === false || raw?.mode === "off") return { mode: "off" };
    if (raw?.mode === "custom") {
        return {
            mode: "custom",
            ttlMinutes: clampNumber(raw.ttlMinutes, 1, 24 * 60, CUSTOM_DEFAULT.ttlMinutes),
            keepHours: clampNumber(raw.keepHours, 0.25, 7 * 24, CUSTOM_DEFAULT.keepHours),
        };
    }
    return { mode: "auto" };
}

export function normalizeCacheKeepAlive(value) {
    const mode = typeof value === "boolean" ? (value ? "auto" : "off") : value?.mode;
    if (mode === "off") return { mode: "off" };
    if (mode !== "custom") return null;
    return {
        mode: "custom",
        ttlMinutes: clampNumber(value.ttlMinutes, 1, 24 * 60, CUSTOM_DEFAULT.ttlMinutes),
        keepHours: clampNumber(value.keepHours, 0.25, 7 * 24, CUSTOM_DEFAULT.keepHours),
    };
}

function providerKey(provider) {
    return `${provider.profileUid || ""}|${provider.id}|${provider.type}|${provider.baseURL}|${provider.model}|${provider.openRouterPins?.[provider.model] || ""}`;
}

let stats = null;
let saveTimer = null;

function loadStats() {
    if (stats) return stats;
    const raw = readJsonFile(STATS_FILE, null, { label: "cache keep-alive stats" });
    stats = {
        models: raw?.models && typeof raw.models === "object" ? raw.models : {},
        gaps: Array.isArray(raw?.gaps) ? raw.gaps.filter((g) => Number.isFinite(g) && g >= 0) : [],
        open: raw?.open && typeof raw.open === "object" ? raw.open : {},
        seeded: raw?.seeded === true,
    };
    if (!stats.seeded) seedFromHistory(stats);
    return stats;
}

const timeOf = (value) => {
    const ms = Date.parse(value || "");
    return Number.isFinite(ms) ? ms : null;
};

function seedFromHistory(s) {
    const events = [];
    let agents = [];
    try {
        agents = fs.readdirSync(SESSION_DIR, { withFileTypes: true }).filter((d) => d.isDirectory());
    } catch {
        // 기록이 아직 없다
    }
    for (const agent of agents) {
        const dir = path.join(SESSION_DIR, agent.name, "sessions");
        let files = [];
        try {
            files = fs
                .readdirSync(dir)
                .filter((name) => /^s\d+\.json$/.test(name))
                .sort();
        } catch {
            continue;
        }
        let lastEnd = null;
        for (const name of files) {
            const turns = readJsonFile(path.join(dir, name), null)?.turns;
            if (!Array.isArray(turns)) continue;
            for (const turn of turns) {
                const times = [timeOf(turn?.at), ...(Array.isArray(turn?.messages) ? turn.messages.map((m) => timeOf(m?.at)) : [])].filter(
                    (t) => t !== null,
                );
                if (!times.length) continue;
                const start = Math.min(...times);
                if (lastEnd !== null && start > lastEnd) events.push([start, start - lastEnd]);
                lastEnd = Math.max(lastEnd ?? 0, ...times);
            }
        }
        if (lastEnd !== null && !s.open[agent.name]) s.open[agent.name] = lastEnd;
    }
    events.sort((a, b) => a[0] - b[0]);
    s.gaps = [...events.slice(-MAX_GAPS).map(([, gap]) => gap), ...s.gaps].slice(-MAX_GAPS);
    s.seeded = true;
    saveStats();
}

function saveStats() {
    if (saveTimer) return;
    saveTimer = setTimeout(() => {
        saveTimer = null;
        try {
            writeJsonAtomic(STATS_FILE, stats);
        } catch (err) {
            console.warn(`tabyBot: cache keep-alive stats save failed: ${err?.message || err}`);
        }
    }, 5000);
    saveTimer.unref?.();
}

function modelStat(provider, profile) {
    const s = loadStats();
    const pin = provider.openRouterPins?.[provider.model] || "";
    const id = `${provider.profileUid || provider.id}|${provider.model}${pin ? `|${pin}` : ""}`;
    s.models[id] ??= { ...(s.models[`${provider.id}|${provider.model}`] || { ttlMs: profile.ttlMs, cached: false, hitGapMs: 0 }) };
    return s.models[id];
}

const clampTtl = (ms) => Math.min(MAX_TTL_MS, Math.max(MIN_TTL_MS, Math.round(ms)));

function learn(stat, { gap, usage, kind = "call", probeFrom = 0, shapeChanged = false }) {
    if (!usage) return;
    const prompt = Number(usage.prompt_tokens ?? usage.input_tokens) || 0;
    const cached = Number(usage.prompt_tokens_details?.cached_tokens ?? usage.input_tokens_details?.cached_tokens) || 0;
    const hinted = Number(usage.cache_ttl_ms) || 0;
    if (hinted) stat.ttlMs = clampTtl(hinted);
    if (prompt < MIN_PROMPT_TOKENS) return;
    if (shapeChanged) {
        saveStats();
        return;
    }
    const hit = cached > 0 && cached >= prompt * CACHE_HIT_SHARE;
    if (cached > 0) stat.cached = true;
    if (hit) {
        stat.streak = (Number(stat.streak) || 0) + 1;
        if (gap > 0 && !(Number(stat.hitGapMs) >= gap)) stat.hitGapMs = gap;
        if (!hinted && gap > 0 && (kind === "probe" || (kind === "call" && gap > stat.ttlMs))) stat.ttlMs = clampTtl(gap);
    } else if (cached <= 0 && stat.cached && gap != null) {
        stat.streak = 0;
        if (kind === "probe") {
            if (probeFrom > 0) stat.ttlMs = clampTtl(probeFrom);
            stat.probeBlockedUntil = Date.now() + PROBE_BLOCK_MS;
        } else if (gap < stat.ttlMs) {
            stat.ttlMs = clampTtl(gap * 0.8);
        }
    } else {
        stat.streak = 0;
    }
    saveStats();
}

function recordGap(key, gapMs) {
    const s = loadStats();
    delete s.open[key];
    s.gaps.push(Math.round(gapMs));
    if (s.gaps.length > MAX_GAPS) s.gaps.splice(0, s.gaps.length - MAX_GAPS);
    saveStats();
}

function markOpen(key, at) {
    const s = loadStats();
    delete s.open[key];
    s.open[key] = at;
    const keys = Object.keys(s.open);
    for (const k of keys) if (at - s.open[k] > OPEN_EXPIRE_MS) delete s.open[k];
    const left = Object.keys(s.open);
    for (const k of left.slice(0, Math.max(0, left.length - MAX_OPEN))) delete s.open[k];
    saveStats();
}

let basePattern = null;

function loadBasePattern() {
    if (basePattern) return basePattern;
    const raw = readJsonFile(PATTERN_FILE, null, { label: "cache keep-alive pattern" });
    const minutes = (list) => (Array.isArray(list) ? list.filter((n) => Number.isFinite(n) && n >= 0).map((n) => n * MINUTE) : []);
    basePattern = { gaps: minutes(raw?.gapsMinutes), open: minutes(raw?.openMinutes) };
    return basePattern;
}

function patternMix() {
    const own = loadStats().gaps.length;
    const base = loadBasePattern().gaps.length;
    const weight = BASE_HALF / (BASE_HALF + own);
    return { own, base, weight, ownShare: own + base * weight > 0 ? own / (own + base * weight) : 0 };
}

function usageCurve(key, now) {
    const s = loadStats();
    const base = loadBasePattern();
    const { weight } = patternMix();
    const obs = [
        ...s.gaps.map((gap) => [gap, true, 1]),
        ...base.gaps.map((gap) => [gap, true, weight]),
        ...base.open.map((idle) => [idle, false, weight]),
    ];
    for (const [k, since] of Object.entries(s.open)) if (k !== key && now > since) obs.push([now - since, false, 1]);
    obs.sort((a, b) => a[0] - b[0]);
    const times = [];
    const values = [];
    const marks = [];
    const after = [];
    let atRisk = obs.reduce((sum, o) => sum + o[2], 0);
    let surv = 1;
    for (let i = 0; i < obs.length; ) {
        const t = obs[i][0];
        let returned = 0;
        let left = 0;
        for (; i < obs.length && obs[i][0] === t; i += 1) {
            if (obs[i][1]) returned += obs[i][2];
            else left += obs[i][2];
        }
        if (returned && atRisk > 0) {
            surv *= Math.max(0, 1 - returned / atRisk);
            times.push(t);
            values.push(surv);
        }
        atRisk -= returned + left;
        marks.push(t);
        after.push(Math.max(0, atRisk));
    }
    const lastAtOrBefore = (list, x) => {
        let lo = 0;
        let hi = list.length;
        while (lo < hi) {
            const mid = (lo + hi) >> 1;
            if (list[mid] <= x) lo = mid + 1;
            else hi = mid;
        }
        return lo - 1;
    };
    const step = (x) => {
        const i = lastAtOrBefore(times, x);
        return i >= 0 ? values[i] : 1;
    };
    const km = (x) => {
        if (x <= SMOOTH_FROM_MS) return step(x);
        const j = Math.floor(Math.log(x / SMOOTH_FROM_MS) / Math.log(SMOOTH_RATIO));
        const a = SMOOTH_FROM_MS * SMOOTH_RATIO ** j;
        const b = a * SMOOTH_RATIO;
        const sa = step(a);
        const sb = step(b);
        if (sa <= 0 || sb <= 0) return step(x);
        const w = Math.log(x / a) / Math.log(SMOOTH_RATIO);
        return Math.exp((1 - w) * Math.log(sa) + w * Math.log(sb));
    };
    const prior = (x) => Math.exp(-2 * (1 - Math.exp(-x / HOUR)));
    const total = obs.reduce((sum, o) => sum + o[2], 0);
    return {
        survivalAfter(idle) {
            const i = lastAtOrBefore(marks, idle);
            const remaining = i >= 0 ? after[i] : total;
            const kmBase = km(idle);
            const priorBase = prior(idle);
            return (x) => {
                const fromData = kmBase > 0 ? km(x) / kmBase : 1;
                return (remaining * fromData + PRIOR_WEIGHT * (prior(x) / priorBase)) / (remaining + PRIOR_WEIGHT);
            };
        },
    };
}

function worthKeeping({ curve, idle, ttl, read, miss }) {
    const surv = curve.survivalAfter(idle);
    let pings = 0;
    for (let k = 1; idle + (k - 1) * ttl < HORIZON_MS; k += 1) {
        pings += surv(idle + (k - 1) * ttl);
        if ((miss - read) * (1 - surv(idle + k * ttl)) > read * pings) return true;
    }
    return false;
}

const missCost = (profile, ttl) => (ttl < HOUR && profile.missShort ? profile.missShort : profile.miss);

const pingGap = (ttl) => Math.max(1000, ttl - Math.max(20_000, ttl * 0.1));

function maxPings(read, miss) {
    if (!(read > 0) || !(miss > read)) return 0;
    return Math.max(1, Math.floor((miss - read) / read));
}

export function worthScheduledKeepAlive({ nextAt, now, ttl, read, miss }) {
    if (!Number.isFinite(nextAt)) return false;
    const pings = Math.max(1, Math.ceil(Math.max(0, nextAt - now) / pingGap(ttl)));
    return pings * read < miss - read;
}

const RETURN_BUCKETS_MINUTES = [5, 30, 60, 6 * 60, 12 * 60, 24 * 60, Number.POSITIVE_INFINITY];

function returnBuckets(weight) {
    const counts = RETURN_BUCKETS_MINUTES.map(() => 0);
    const add = (gap, w) => {
        const i = RETURN_BUCKETS_MINUTES.findIndex((limit) => gap < limit * MINUTE);
        counts[i] += w;
    };
    for (const gap of loadStats().gaps) add(gap, 1);
    for (const gap of loadBasePattern().gaps) add(gap, weight);
    const total = counts.reduce((sum, n) => sum + n, 0);
    return RETURN_BUCKETS_MINUTES.map((limit, i) => ({
        underMinutes: Number.isFinite(limit) ? limit : null,
        percent: total ? Math.round((counts[i] / total) * 100) : 0,
    }));
}

export function cacheKeepAliveSummary(provider, config = loadUserConfig()) {
    const profile = profileOf(provider);
    if (!profile) return null;
    const settings = cacheKeepAliveSettings(provider, config);
    const stat = modelStat(provider, profile);
    const mix = patternMix();
    const pattern = { own: mix.own, base: mix.base, ownShare: Math.round(mix.ownShare * 100), returns: returnBuckets(mix.weight) };
    if (settings.mode === "custom") {
        return { ...settings, ttlMs: settings.ttlMinutes * MINUTE, keepMs: settings.keepHours * HOUR, pattern };
    }
    const ttl = stat.ttlMs;
    const curve = usageCurve(null, Date.now());
    let idle = ttl * 0.9;
    let pings = 0;
    while (idle < HORIZON_MS && worthKeeping({ curve, idle, ttl, read: profile.read, miss: missCost(profile, ttl) })) {
        pings += 1;
        idle += ttl;
    }
    return { mode: settings.mode, ttlMs: ttl, keepMs: pings ? idle - ttl * 0.1 : 0, cachedSeen: stat.cached, pattern };
}

const entries = new Map();
let queue = Promise.resolve();
let keepAliveIdleHandler = null;
let noKeepAliveHandler = null;

export function setKeepAliveIdleHandler(handler) {
    keepAliveIdleHandler = typeof handler === "function" ? handler : null;
}

export function setNoKeepAliveHandler(handler) {
    noKeepAliveHandler = typeof handler === "function" ? handler : null;
}

function enqueue(task) {
    const run = queue.then(task, task);
    queue = run.catch(() => {
        // 실패는 호출한 쪽에서 처리했다
    });
    return run;
}

function drop(entry) {
    clearTimeout(entry.timer);
    entry.abort?.abort();
    if (entries.get(entry.key) === entry) entries.delete(entry.key);
}

function ttlFor(entry, settings = cacheKeepAliveSettings(entry.provider)) {
    return settings.mode === "custom" ? settings.ttlMinutes * MINUTE : modelStat(entry.provider, entry.profile).ttlMs;
}

function schedule(entry) {
    clearTimeout(entry.timer);
    const settings = cacheKeepAliveSettings(entry.provider);
    const ttl = ttlFor(entry, settings);
    const stat = modelStat(entry.provider, entry.profile);
    const now = Date.now();
    const probeFrom =
        settings.mode !== "custom" &&
        entry.toolsSent &&
        (Number(stat.streak) || 0) > 0 &&
        now >= (Number(stat.probeBlockedUntil) || 0) &&
        ttl < MAX_PROBE_MS
            ? ttl
            : 0;
    const probe = probeFrom ? Math.min(MAX_PROBE_MS, Math.round(probeFrom * PROBE_GROWTH)) : 0;
    entry.probeFrom = probeFrom;
    const at = entry.touchedAt + (probe || pingGap(ttl));
    entry.timer = setTimeout(() => void fire(entry), Math.max(1000, at - now));
    entry.timer.unref?.();
}

function worthPinging(entry) {
    let current = null;
    try {
        const fresh = getMergedProvider(loadUserConfig(), entry.provider.presetUid);
        current = entry.provider.modelOverride ? { ...fresh, model: entry.provider.model, openRouterPins: {} } : fresh;
    } catch {
        return false; // 설정을 읽을 수 없으면 보내지 않는다
    }
    if (providerKey(current) !== providerKey(entry.provider)) return false;
    const settings = cacheKeepAliveSettings(current);
    if (settings.mode === "off" || entry.promptTokens < MIN_PROMPT_TOKENS) return false;
    const now = Date.now();
    const idle = now - entry.endedAt;
    if (settings.mode === "custom") return idle < Math.max(settings.keepHours * HOUR, entry.waiting === "tools" ? MAX_TOOL_WAIT_MS : 0);
    if (!modelStat(entry.provider, entry.profile).cached) return false;
    const ttl = ttlFor(entry, settings);
    const read = entry.profile.read;
    const miss = missCost(entry.profile, ttl);
    const cap = maxPings(read, miss);
    if (entry.waiting === "tools") return idle < MAX_TOOL_WAIT_MS && entry.pings < cap;
    const nextAt = nextScheduledRunAt(entry.key, now);
    if (nextAt != null && entry.pings < cap && worthScheduledKeepAlive({ nextAt, now, ttl, read, miss })) return true;
    const curve = usageCurve(entry.key, now);
    return worthKeeping({ curve, idle, ttl, read, miss });
}

function pingMessages(entry) {
    const tail = entry.messages.slice(entry.length);
    const reply = tail[0];
    if (entry.waiting === "user" && tail.length === 1 && reply?.role === "assistant" && !reply.tool_calls?.length && reply.content) {
        return [...entry.messages, { role: "user", content: PING_TEXT }];
    }
    return entry.messages.slice(0, entry.length);
}

async function fire(entry) {
    if (entries.get(entry.key) !== entry) return;
    if (!worthPinging(entry)) {
        drop(entry);
        keepAliveIdleHandler?.(entry.key);
        return;
    }
    const abort = new AbortController();
    entry.abort = abort;
    const timer = setTimeout(() => abort.abort(), PING_TIMEOUT_MS);
    try {
        const result = await enqueue(async () => {
            if (abort.signal.aborted) return { skipped: true };
            const sentAt = Date.now();
            const usage = await entry.ping({
                cacheKey: entry.key,
                messages: pingMessages(entry),
                tools: entry.tools,
                tool_choice: "auto",
                signal: abort.signal,
            });
            return { sentAt, usage };
        });
        if (entries.get(entry.key) !== entry || result.skipped) return;
        if (result.usage === null && entry.provider.type === "claude-agent-sdk") {
            drop(entry);
            return;
        }
        const gap = result.sentAt - entry.touchedAt;
        const toolsSent = Boolean(entry.tools?.length);
        const shapeChanged = toolsSent !== Boolean(entry.toolsSent);
        entry.touchedAt = result.sentAt;
        entry.toolsSent = toolsSent;
        entry.pings += 1;
        recordUsage(entry.provider, result.usage, "ping");
        learn(modelStat(entry.provider, entry.profile), {
            gap,
            usage: result.usage,
            kind: entry.probeFrom > 0 ? "probe" : "ping",
            probeFrom: entry.probeFrom,
            shapeChanged,
        });
        entry.probeFrom = 0;
        const cached = Number(result.usage?.prompt_tokens_details?.cached_tokens ?? result.usage?.input_tokens_details?.cached_tokens);
        const prompt = Number(result.usage?.prompt_tokens ?? result.usage?.input_tokens);
        console.log(`tabyBot: cache keep-alive ${entry.key} #${entry.pings} cached=${Number.isFinite(cached) ? `${cached}/${prompt}` : "?"}`);
        schedule(entry);
    } catch (err) {
        if (entries.get(entry.key) !== entry) return;
        console.warn(`tabyBot: cache keep-alive ${entry.key} failed: ${String(err?.message || err).slice(0, 200)}`);
        drop(entry);
    } finally {
        clearTimeout(timer);
        if (entry.abort === abort) entry.abort = null;
    }
}

function beginCall(key, now) {
    const prev = entries.get(key) || null;
    if (prev) {
        clearTimeout(prev.timer);
        prev.abort?.abort();
        entries.delete(key);
        if (prev.waiting === "user") recordGap(key, now - prev.endedAt);
    } else {
        const since = loadStats().open[key];
        if (since) recordGap(key, now - since);
    }
    return prev;
}

function finishCall({ key, client, profile, args, response, startedAt, prev }) {
    const usage = response?.usage || null;
    const stat = modelStat(client.provider, profile);
    const toolsSent = Boolean(args.tools?.length);
    const shapeChanged = Boolean(prev) && toolsSent !== Boolean(prev.toolsSent);
    learn(stat, { gap: prev && !shapeChanged ? startedAt - prev.touchedAt : null, usage, shapeChanged });
    const message = response?.choices?.[0]?.message;
    const waiting = message?.tool_calls?.length ? "tools" : "user";
    const endedAt = Date.now();
    const entry = {
        key,
        provider: client.provider,
        profile,
        ping: client.ping,
        messages: args.messages,
        length: args.messages.length,
        tools: args.tools?.length ? args.tools : prev?.tools,
        toolsSent,
        promptTokens: Number(usage?.prompt_tokens ?? usage?.input_tokens) || 0,
        waiting,
        touchedAt: startedAt,
        endedAt,
        pings: 0,
        timer: null,
        abort: null,
    };
    entries.set(key, entry);
    if (entries.size > MAX_ENTRIES) drop(entries.values().next().value);
    if (waiting === "user") markOpen(key, endedAt);
    schedule(entry);
}

export function withCacheKeepAlive(client) {
    const profile = profileOf(client.provider);
    if (!profile || typeof client.ping !== "function") {
        const complete = client.complete;
        return {
            ...client,
            async complete(args) {
                const response = await complete(args);
                if (args?.cacheKey) noKeepAliveHandler?.(String(args.cacheKey));
                return response;
            },
        };
    }
    const complete = client.complete;
    return {
        ...client,
        async complete(args) {
            if (!args?.cacheKey || !Array.isArray(args.messages)) return complete(args);
            const key = String(args.cacheKey);
            const startedAt = Date.now();
            const prev = beginCall(key, startedAt);
            const response = await complete(args);
            finishCall({ key, client, profile, args, response, startedAt, prev });
            return response;
        },
    };
}
