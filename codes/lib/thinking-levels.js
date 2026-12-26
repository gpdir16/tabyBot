import { loadProviderConfig } from "./config-loader.js";

const LABELS = {
    en: { off: "Off", none: "None", minimal: "Minimal", low: "Low", medium: "Medium", high: "High", xhigh: "XHigh", max: "Max" },
    ko: { off: "끔", none: "없음", minimal: "최소", low: "낮음", medium: "중간", high: "높음", xhigh: "매우 높음", max: "최대" },
    ja: { off: "オフ", none: "なし", minimal: "最小", low: "低", medium: "中", high: "高", xhigh: "超高", max: "最大" },
};

export function getProviderThinkingMeta(providerId) {
    try {
        const p = loadProviderConfig(providerId);
        const levels = Array.isArray(p.thinkingLevels) ? p.thinkingLevels.map(String) : [];
        return {
            levels: levels.map((l) => l.toLowerCase()),
            defaultLevel: String(p.defaultThinkingLevel || levels[0] || "medium").toLowerCase(),
            param: p.thinkingParam || "reasoning_effort",
        };
    } catch {
        return { levels: [], defaultLevel: "medium", param: "reasoning_effort" };
    }
}

export function thinkingLevelLabel(lang, level) {
    const L = String(level || "").toLowerCase();
    const map = LABELS[lang] || LABELS.en;
    return map[L] || L;
}

export function normalizeThinkingLevel(value, providerIdOrMeta) {
    let meta;
    if (providerIdOrMeta && typeof providerIdOrMeta === "object") {
        const hasMeta = Array.isArray(providerIdOrMeta.levels) || providerIdOrMeta.defaultLevel !== undefined;
        meta = hasMeta
            ? {
                  levels: Array.isArray(providerIdOrMeta.levels) ? providerIdOrMeta.levels.map((level) => String(level).toLowerCase()) : [],
                  defaultLevel: String(providerIdOrMeta.defaultLevel || "medium").toLowerCase(),
                  param: providerIdOrMeta.param || "reasoning_effort",
              }
            : getProviderThinkingMeta(providerIdOrMeta.providerId || "default");
    } else {
        meta = getProviderThinkingMeta(typeof providerIdOrMeta === "string" ? providerIdOrMeta : "default");
    }
    const v = String(value ?? "")
        .toLowerCase()
        .trim();
    if (!v) return meta.defaultLevel;
    if (!meta.levels.length) return v;
    if (meta.levels.includes(v)) return v;
    return meta.defaultLevel;
}
