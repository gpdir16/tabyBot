import assert from "node:assert/strict";
import test from "node:test";
import { loadProviderConfig } from "../../codes/lib/config-loader.js";
import { normalizeModelsList } from "../../codes/lib/llm/models.js";

test("vercel-ai-gateway 제공자 설정은 OpenAI 호환 엔드포인트를 쓴다", () => {
    assert.deepEqual(loadProviderConfig("vercel-ai-gateway"), {
        id: "vercel-ai-gateway",
        type: "openai-compatible",
        baseURL: "https://ai-gateway.vercel.sh/v1",
        keysUrl: "https://vercel.com/dashboard/ai-gateway/api-keys",
        thinkingLevels: ["none", "minimal", "low", "medium", "high", "xhigh", "max"],
        defaultThinkingLevel: "high",
        thinkingParam: "reasoning_effort",
    });
});

test("normalizeModelsList: Vercel 모델 목록에서 언어 모델만 남긴다", () => {
    const models = normalizeModelsList({
        object: "list",
        data: [
            {
                id: "alibaba/qwen-3-14b",
                name: "Qwen3-14B",
                type: "language",
                context_window: 40960,
                modalities: { input: ["text"], output: ["text"] },
            },
            { id: "alibaba/happywan", name: "HappyWan", type: "video", context_window: 0 },
            { id: "openai/text-embedding-3-small", name: "Embed", type: "embedding", context_window: 8191 },
            {
                id: "google/gemini-2.5-flash",
                name: "Gemini 2.5 Flash",
                type: "language",
                context_window: 1048576,
                modalities: { input: ["text", "image"] },
            },
        ],
    });

    assert.deepEqual(
        models.map((m) => [m.id, m.label, m.contextWindow, m.supportsVision]),
        [
            ["google/gemini-2.5-flash", "Gemini 2.5 Flash", 1048576, true],
            ["alibaba/qwen-3-14b", "Qwen3-14B", 40960, false],
        ],
    );
});
