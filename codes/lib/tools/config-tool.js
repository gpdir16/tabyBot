import { getMergedProvider, loadUserConfig, saveUserConfig } from "../config-loader.js";
import { defaultPreset, ensurePresets } from "../model-presets.js";
import { normalizeThinkingLevel } from "../thinking-levels.js";
import { restartUpdateScheduler } from "../update/scheduler.js";

// 생성 정책과 보안 설정은 에이전트가 스스로 바꿀 수 없게 config_set에서 제외한다. 사용자는 설정 화면에서만 바꿀 수 있다.
const ALLOWED_KEYS = new Set(["language", "thinkingLevel", "updateCheckEnabled"]);

export const configToolDefinitions = [
    {
        type: "function",
        function: {
            name: "config_set",
            description: "Update non-secret runtime config. language, thinkingLevel (provider /models), updateCheckEnabled.",
            parameters: {
                type: "object",
                properties: {
                    language: { type: "string", enum: ["en", "ko", "ja"] },
                    thinkingLevel: { type: "string", description: "Level from provider /models metadata" },
                    updateCheckEnabled: { type: "boolean" },
                },
            },
        },
    },
];

export function executeConfigTool(name, args) {
    if (name !== "config_set") return { error: `Unknown config tool: ${name}` };

    const config = loadUserConfig();
    let updated = false;
    const a = args || {};

    for (const key of Object.keys(a)) {
        if (!ALLOWED_KEYS.has(key)) {
            return { error: `Field not allowed via config_set: ${key}` };
        }
    }

    if (a.language !== undefined) {
        if (!["en", "ko", "ja"].includes(a.language)) {
            return { error: "language must be en, ko, or ja" };
        }
        config.language = a.language;
        updated = true;
    }
    if (a.thinkingLevel !== undefined) {
        // 추론 깊이는 기본 모델 프리셋의 것이다.
        ensurePresets(config);
        const preset = defaultPreset(config);
        preset.thinkingLevel = normalizeThinkingLevel(a.thinkingLevel, getMergedProvider(config).id);
        updated = true;
    }
    if (a.updateCheckEnabled !== undefined) {
        config.updateCheckEnabled = Boolean(a.updateCheckEnabled);
        updated = true;
    }
    if (!updated) return { error: "No allowed fields provided" };
    saveUserConfig(config);
    if (a.updateCheckEnabled !== undefined) restartUpdateScheduler();
    return {
        ok: true,
        language: config.language,
        thinkingLevel: defaultPreset(config).thinkingLevel,
        updateCheckEnabled: config.updateCheckEnabled,
        nsfwLevel: config.nsfwLevel,
    };
}
