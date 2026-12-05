import assert from "node:assert/strict";
import test from "node:test";
import { getProviderThinkingMeta, normalizeThinkingLevel, thinkingLevelLabel } from "../../codes/lib/thinking-levels.js";

// getProviderThinkingMeta는 codes/config/provider/*.json을 읽는다. 아래 기대값은 그 파일들의 실제 내용이다.

test("getProviderThinkingMeta: 프로바이더별 정확한 메타데이터", () => {
    assert.deepEqual(getProviderThinkingMeta("claude"), {
        levels: ["low", "medium", "high", "xhigh", "max"],
        defaultLevel: "high",
        param: "reasoning_effort",
    });
    assert.deepEqual(getProviderThinkingMeta("codex"), {
        levels: ["none", "low", "medium", "high", "max"],
        defaultLevel: "high",
        param: "reasoning",
    });
    assert.deepEqual(getProviderThinkingMeta("grok"), {
        levels: ["low", "medium", "high", "xhigh"],
        defaultLevel: "high",
        param: "reasoning",
    });
    assert.deepEqual(getProviderThinkingMeta("github-copilot"), {
        levels: ["off"],
        defaultLevel: "off",
        param: "reasoning_effort",
    });
    assert.deepEqual(getProviderThinkingMeta("openrouter"), {
        levels: ["none", "minimal", "low", "medium", "high", "xhigh", "max"],
        defaultLevel: "high",
        param: "reasoning_effort",
    });
});

test("getProviderThinkingMeta: 없는 프로바이더는 기본값으로 떨어진다", () => {
    const meta = getProviderThinkingMeta("존재하지-않는-프로바이더");
    assert.deepEqual(meta, { levels: [], defaultLevel: "medium", param: "reasoning_effort" });
});

test("getProviderThinkingMeta: levels를 소문자로 정규화한다", () => {
    const meta = getProviderThinkingMeta("default");
    assert.ok(meta.levels.every((level) => level === level.toLowerCase()));
});

test("불변 조건: 기본 레벨은 목록에 있거나 목록이 비어 있다", () => {
    for (const id of ["claude", "codex", "grok", "github-copilot", "openrouter", "upstage", "ollama", "nope"]) {
        const { levels, defaultLevel } = getProviderThinkingMeta(id);
        if (!levels.length) continue;
        assert.ok(levels.includes(defaultLevel), `${id}: defaultLevel=${defaultLevel} levels=${levels.join(",")}`);
    }
});

// ── 라벨 ────────────────────────────────────────────────

test("thinkingLevelLabel: 언어별 정확한 라벨", () => {
    assert.equal(thinkingLevelLabel("en", "high"), "High");
    assert.equal(thinkingLevelLabel("ko", "high"), "높음");
    assert.equal(thinkingLevelLabel("ja", "high"), "高");
    assert.equal(thinkingLevelLabel("ko", "xhigh"), "매우 높음");
    assert.equal(thinkingLevelLabel("ja", "xhigh"), "超高");
});

test("thinkingLevelLabel: 없는 언어는 영어로 떨어진다", () => {
    assert.equal(thinkingLevelLabel("fr", "medium"), "Medium");
    assert.equal(thinkingLevelLabel("", "medium"), "Medium");
    assert.equal(thinkingLevelLabel(undefined, "medium"), "Medium");
    assert.equal(thinkingLevelLabel(null, "medium"), "Medium");
});

test("thinkingLevelLabel: 모르는 레벨은 소문자로 그대로", () => {
    assert.equal(thinkingLevelLabel("ko", "ULTRA"), "ultra");
    assert.equal(thinkingLevelLabel("ko", ""), "");
    assert.equal(thinkingLevelLabel("ko", null), "");
    assert.equal(thinkingLevelLabel("ko", undefined), "");
});

test("characterization: off는 언어별로 다르게 번역된다", () => {
    assert.equal(thinkingLevelLabel("en", "off"), "Off");
    assert.equal(thinkingLevelLabel("ko", "off"), "끔");
    assert.equal(thinkingLevelLabel("ja", "off"), "オフ");
});

// ── 정규화 ──────────────────────────────────────────────

test("normalizeThinkingLevel: 빈 값은 프로바이더 기본값", () => {
    assert.equal(normalizeThinkingLevel("", "claude"), "high");
    assert.equal(normalizeThinkingLevel(null, "claude"), "high");
    assert.equal(normalizeThinkingLevel(undefined, "claude"), "high");
    assert.equal(normalizeThinkingLevel("   ", "codex"), "high");
    assert.equal(normalizeThinkingLevel("", "github-copilot"), "off");
});

test("normalizeThinkingLevel: 대소문자와 공백을 정리해 허용 목록과 맞춘다", () => {
    assert.equal(normalizeThinkingLevel("HIGH", "claude"), "high");
    assert.equal(normalizeThinkingLevel("  XHigh  ", "claude"), "xhigh");
    assert.equal(normalizeThinkingLevel("MAX", "claude"), "max");
});

test("normalizeThinkingLevel: 허용 목록에 없으면 기본값으로 되돌린다", () => {
    assert.equal(normalizeThinkingLevel("ultra", "claude"), "high");
    assert.equal(normalizeThinkingLevel("off", "claude"), "high", "claude는 off를 허용하지 않는다");
    assert.equal(normalizeThinkingLevel("high", "github-copilot"), "off", "copilot은 off만 허용한다");
});

test("normalizeThinkingLevel: 레벨 목록이 없는 프로바이더는 입력을 그대로 둔다", () => {
    assert.equal(normalizeThinkingLevel("Custom-Level", "없는-프로바이더"), "custom-level");
    assert.equal(normalizeThinkingLevel("anything", "없는-프로바이더"), "anything");
});

test("normalizeThinkingLevel: 객체 인자에서 providerId를 읽는다", () => {
    assert.equal(normalizeThinkingLevel("max", { providerId: "claude" }), "max");
    assert.equal(normalizeThinkingLevel("max", { providerId: "github-copilot" }), "off");
    assert.equal(normalizeThinkingLevel("none", { providerId: "grok" }), "high", "grok에는 none이 없다");
});

test("normalizeThinkingLevel: providerId가 없는 객체는 default 프로바이더로 본다", () => {
    assert.equal(normalizeThinkingLevel("minimal", {}), "minimal", "default에는 minimal이 있다");
    assert.equal(normalizeThinkingLevel("max", {}), "high", "default에는 max가 없다");
});

// 반례: 매개변수 이름은 providerIdOrMeta지만, 넘긴 meta 객체의 levels는 무시된다.
// 호출부가 이미 조회한 meta를 넘기면 의도한 레벨이 아니라 default 프로바이더 기준으로 정규화된다.
test("반례: normalizeThinkingLevel은 넘긴 meta의 levels를 무시한다", () => {
    const meta = { providerId: "claude", levels: ["alpha", "beta"], defaultLevel: "beta", param: "reasoning_effort" };
    assert.equal(normalizeThinkingLevel("alpha", meta), "high", "meta.levels의 alpha가 아니라 claude 기본값 high가 나온다");
    assert.equal(normalizeThinkingLevel("beta", meta), "high");
});

test("불변 조건: 프로바이더에 레벨 목록이 있으면 결과는 그 목록 안에 있다", () => {
    for (const id of ["claude", "codex", "grok", "github-copilot", "openrouter", "opencode-go"]) {
        const { levels } = getProviderThinkingMeta(id);
        for (const input of ["", "none", "minimal", "low", "medium", "high", "xhigh", "max", "off", "bogus"]) {
            const out = normalizeThinkingLevel(input, id);
            assert.ok(levels.includes(out), `${id}: ${JSON.stringify(input)} -> ${out} (levels=${levels.join(",")})`);
        }
    }
});

test("불변 조건: 결과는 항상 소문자이고 앞뒤 공백이 없다", () => {
    for (const id of ["claude", "codex", "없는-프로바이더"]) {
        for (const input of ["  HIGH ", "BogUs", "", "MAX"]) {
            const out = normalizeThinkingLevel(input, id);
            assert.equal(out, out.trim().toLowerCase(), `${id} ${JSON.stringify(input)} -> ${out}`);
        }
    }
});
