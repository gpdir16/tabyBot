import cron from "node-cron";
import { loadAgentConfig, loadUserConfig } from "./config-loader.js";
import { isValidTimeZone } from "./scheduling/time.js";

function numOr(value, fallback) {
    const n = Number(value);
    return Number.isFinite(n) ? n : fallback;
}

function boolOr(value, fallback) {
    return typeof value === "boolean" ? value : fallback;
}

function strOr(value, fallback) {
    return typeof value === "string" && value.trim() ? value.trim() : fallback;
}

export function getDreamingConfig() {
    const userCfg = loadUserConfig();
    const agent = loadAgentConfig().dreaming || {};
    const user = userCfg.selfImprovement?.dreaming || {};
    return {
        enabled: boolOr(user.enabled, boolOr(agent.enabled, true)),
        cron: strOr(user.cron, strOr(agent.cron, "0 4 * * *")),
        idleMin: numOr(user.idleMin, numOr(agent.idleMin, 30)),
        maxOpsPerRun: numOr(user.maxOpsPerRun, numOr(agent.maxOpsPerRun, 5)),
        maxCleanupPerRun: numOr(user.maxCleanupPerRun, numOr(agent.maxCleanupPerRun, 10)),
        timezone: strOr(user.timezone, strOr(agent.timezone, strOr(userCfg.timezone, ""))),
    };
}

export function getReviewConfig(userCfg = loadUserConfig(), agentCfg = loadAgentConfig()) {
    const agent = agentCfg.dreaming || {};
    const user = userCfg.selfImprovement?.review || {};
    return {
        enabled: boolOr(user.enabled, boolOr(agent.reviewEnabled, true)),
        minToolCalls: numOr(user.minToolCalls, numOr(agent.reviewMinToolCalls, 16)),
    };
}

export function getProactiveConfig() {
    const userCfg = loadUserConfig();
    const agent = loadAgentConfig().proactive || {};
    const user = userCfg.selfImprovement?.proactive || {};
    return {
        enabled: boolOr(user.enabled, boolOr(agent.enabled, true)),
        intervalMin: numOr(user.intervalMin, numOr(agent.intervalMin, 360)),
        activeStartHour: numOr(user.activeStartHour, numOr(agent.activeStartHour, 8)),
        activeEndHour: numOr(user.activeEndHour, numOr(agent.activeEndHour, 23)),
        idleMin: numOr(user.idleMin, numOr(agent.idleMin, 30)),
        timezone: strOr(user.timezone, strOr(agent.timezone, strOr(userCfg.timezone, ""))),
    };
}

const SI_FIELDS = {
    dreaming: {
        enabled: "bool",
        cron: "cron",
        idleMin: ["num", 0, 1440],
        maxOpsPerRun: ["int", 1, 50],
        maxCleanupPerRun: ["int", 1, 50],
        timezone: "tz",
    },
    review: {
        enabled: "bool",
        minToolCalls: ["int", 8, 100],
    },
    proactive: {
        enabled: "bool",
        intervalMin: ["num", 5, 1440],
        activeStartHour: ["int", 0, 23],
        activeEndHour: ["int", 0, 24],
        idleMin: ["num", 0, 1440],
        timezone: "tz",
    },
};

function applyPatchField(out, key, spec, value) {
    if (spec === "bool") {
        out[key] = Boolean(value);
        return null;
    }
    if (spec === "cron") {
        const v = String(value ?? "").trim();
        if (v && !cron.validate(v)) return "invalid_cron";
        out[key] = v;
        return null;
    }
    if (spec === "tz") {
        const v = String(value ?? "").trim();
        if (v && !isValidTimeZone(v)) return "invalid_timezone";
        out[key] = v;
        return null;
    }
    const [kind, lo, hi] = spec;
    const n = Number(value);
    if (!Number.isFinite(n)) return "invalid_self_improvement";
    const rounded = kind === "int" ? Math.round(n) : n;
    out[key] = Math.min(hi, Math.max(lo, rounded));
    return null;
}

export function applySelfImprovementPatch(target, patch) {
    if (typeof patch !== "object" || patch === null) return "invalid_self_improvement";
    for (const [section, fields] of Object.entries(SI_FIELDS)) {
        const src = patch[section];
        if (src === undefined) continue;
        if (typeof src !== "object" || src === null) return "invalid_self_improvement";
        target[section] = target[section] || {};
        for (const [key, spec] of Object.entries(fields)) {
            if (src[key] === undefined) continue;
            const error = applyPatchField(target[section], key, spec, src[key]);
            if (error) return error;
        }
    }
    return null;
}
