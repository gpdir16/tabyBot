import assert from "node:assert/strict";
import test from "node:test";
import {
    addPreset,
    applyPresetPatch,
    clampContextTriggerPercent,
    defaultPreset,
    ensurePresets,
    findPreset,
    presetsOf,
    presetsUsingProfile,
    removePreset,
    retryCountOf,
    RETRY_COUNT_OPTIONS,
} from "../../codes/lib/model-presets.js";

function emptyConfig() {
    return { provider: { id: "default", model: "gpt-4o" }, activeProviderProfile: "prof-init", modelPresets: undefined };
}

test("clampContextTriggerPercent: 항상 [10, 95] 정수", () => {
    assert.equal(clampContextTriggerPercent(1), 10);
    assert.equal(clampContextTriggerPercent(0), 10);
    assert.equal(clampContextTriggerPercent(-50), 10);
    assert.equal(clampContextTriggerPercent(96), 95);
    assert.equal(clampContextTriggerPercent(1000), 95);
    assert.equal(clampContextTriggerPercent(50.4), 50);
    assert.equal(clampContextTriggerPercent("60"), 60);
    // NaN은 Math.max에서 NaN으로 전파된다. 이 동작을 고정한다.
    assert.ok(Number.isNaN(clampContextTriggerPercent("abc")));
});

test("불변 조건: 모델 재시도 선택지는 0, 1, 4, 8, 16, 32, 64회입니다", () => {
    assert.deepEqual(RETRY_COUNT_OPTIONS, [0, 1, 4, 8, 16, 32, 64]);
    for (const retryCount of RETRY_COUNT_OPTIONS) {
        assert.equal(retryCountOf({ retryCount }), retryCount);
    }
});

test("retryCountOf: 최대 64회로 제한하고 잘못된 값에는 기본값 1을 씁니다", () => {
    assert.equal(retryCountOf({ retryCount: 5 }), 5);
    assert.equal(retryCountOf({ retryCount: 99 }), 64);
    assert.equal(retryCountOf({ retryCount: -1 }), 1);
    assert.equal(retryCountOf({ retryCount: "abc" }), 1);
    assert.equal(retryCountOf({}), 1);
    assert.equal(retryCountOf(null), 1);
    assert.equal(retryCountOf({ retryCount: 2.6 }), 3);
});

test("불변 조건: presetsOf는 절대 빈 배열을 돌려주지 않는다", () => {
    assert.equal(presetsOf({}).length, 1);
    assert.equal(presetsOf(null).length, 1);
    assert.equal(presetsOf({ modelPresets: [] }).length, 1);
    assert.equal(presetsOf({ modelPresets: [{ noUid: true }] }).length, 1);
    assert.equal(presetsOf({ modelPresets: [{ uid: "a" }, { uid: "b" }] }).length, 2);
});

test("presetsOf: 레거시 provider 설정을 initial 프리셋으로 승격", () => {
    const config = {
        provider: { id: "default", model: "gpt-4o", openRouterProvider: "anthropic" },
        activeProviderProfile: "prof-1",
        thinkingLevel: "high",
    };
    const [preset] = presetsOf(config);
    assert.equal(preset.uid, "initial");
    assert.equal(preset.model, "gpt-4o");
    assert.equal(preset.profile, "prof-1");
    assert.equal(preset.thinkingLevel, "high");
    assert.equal(preset.openRouterPin, "anthropic");
});

test("presetsOf: github-copilot은 autoMode가 꺼지지 않으면 model이 auto", () => {
    assert.equal(presetsOf({ provider: { id: "github-copilot", model: "gpt-5" } })[0].model, "auto");
    assert.equal(presetsOf({ provider: { id: "github-copilot", model: "gpt-5", autoMode: false } })[0].model, "gpt-5");
    assert.equal(presetsOf({ provider: { id: "other", model: "gpt-5" } })[0].model, "gpt-5");
});

test("defaultPreset: defaultModelPreset이 없으면 첫 항목", () => {
    const config = { modelPresets: [{ uid: "a" }, { uid: "b" }] };
    assert.equal(defaultPreset(config).uid, "a");
    assert.equal(defaultPreset({ ...config, defaultModelPreset: "b" }).uid, "b");
    assert.equal(defaultPreset({ ...config, defaultModelPreset: "없음" }).uid, "a");
});

test("findPreset: 없는 uid는 기본 프리셋으로 떨어진다", () => {
    const config = { modelPresets: [{ uid: "a" }, { uid: "b" }] };
    assert.equal(findPreset(config, "b").uid, "b");
    assert.equal(findPreset(config, "zzz").uid, "a");
    assert.equal(findPreset(config).uid, "a");
});

test("ensurePresets: 설정을 채우고 변경 여부를 알려준다", () => {
    const config = emptyConfig();
    assert.equal(ensurePresets(config), true);
    assert.ok(Array.isArray(config.modelPresets));
    assert.ok(config.modelPresets.some((p) => p.uid === config.defaultModelPreset));
    // 두 번째 호출은 아무것도 바꾸지 않는다
    assert.equal(ensurePresets(config), false);
});

test("불변 조건: ensurePresets 후 defaultModelPreset은 항상 존재하는 프리셋이다", () => {
    const cases = [
        {},
        { modelPresets: null },
        { modelPresets: [{ uid: "x" }], defaultModelPreset: "missing" },
        { modelPresets: [{ name: "uid없음" }], defaultModelPreset: "missing" },
    ];
    for (const config of cases) {
        ensurePresets(config);
        assert.ok(
            config.modelPresets.some((p) => p.uid === config.defaultModelPreset),
            `실패 케이스: ${JSON.stringify(config)}`,
        );
    }
});

test("applyPresetPatch: 이름은 공백을 정리하고 60자로 자른다", () => {
    const preset = { uid: "p" };
    applyPresetPatch(preset, { name: "  여러   공백   이름  " }, []);
    assert.equal(preset.name, "여러 공백 이름");
    assert.equal(preset.named, true);

    applyPresetPatch(preset, { name: "가".repeat(100) }, []);
    assert.equal(preset.name.length, 60);

    applyPresetPatch(preset, { name: "   " }, []);
    assert.equal(preset.name, "");
    assert.equal("named" in preset, false);
});

test("applyPresetPatch: 프로필을 바꾸면 모델과 핀이 초기화된다", () => {
    const preset = { uid: "p", profile: "a", model: "m1", openRouterPin: "pin", autoModelCandidates: ["x"] };
    const error = applyPresetPatch(preset, { profile: "b" }, ["a", "b"]);
    assert.equal(error, null);
    assert.equal(preset.profile, "b");
    assert.equal(preset.model, "");
    assert.equal("openRouterPin" in preset, false);
    assert.equal("autoModelCandidates" in preset, false);
});

test("applyPresetPatch: 같은 프로필을 다시 지정하면 모델을 유지한다", () => {
    const preset = { uid: "p", profile: "a", model: "m1" };
    applyPresetPatch(preset, { profile: "a" }, ["a", "b"]);
    assert.equal(preset.model, "m1");
});

test("applyPresetPatch: 존재하지 않는 프로필은 거부한다", () => {
    const preset = { uid: "p", profile: "a" };
    const error = applyPresetPatch(preset, { profile: "없음" }, ["a"]);
    assert.deepEqual(error, { error: "unknown_profile" });
    assert.equal(preset.profile, "a");
});

test("applyPresetPatch: 모델을 바꾸면 핀을 지우고, 같은 모델이면 유지한다", () => {
    const preset = { uid: "p", model: "m1", openRouterPin: "pin" };
    applyPresetPatch(preset, { model: "m1" }, []);
    assert.equal(preset.openRouterPin, "pin");
    applyPresetPatch(preset, { model: "m2" }, []);
    assert.equal("openRouterPin" in preset, false);

    applyPresetPatch(preset, { model: "m3", openRouterPin: "new-pin" }, []);
    assert.equal(preset.openRouterPin, "new-pin");
});

test("applyPresetPatch: 모델 길이 상한 200", () => {
    const preset = { uid: "p" };
    assert.deepEqual(applyPresetPatch(preset, { model: "m".repeat(201) }, []), { error: "model_too_long" });
    assert.equal(applyPresetPatch(preset, { model: "m".repeat(200) }, []), null);
});

test("applyPresetPatch: autoModelCandidates는 중복 제거, 공백 제거, 30개 제한", () => {
    const preset = { uid: "p" };
    const many = Array.from({ length: 40 }, (_, i) => ` m${i % 20} `);
    applyPresetPatch(preset, { autoModelCandidates: many }, []);
    assert.equal(preset.autoModelCandidates.length, 20);
    assert.ok(preset.autoModelCandidates.every((m) => m === m.trim() && m));
    assert.deepEqual(applyPresetPatch(preset, { autoModelCandidates: "not-array" }, []), { error: "invalid_auto_model_candidates" });
    applyPresetPatch(preset, { autoModelCandidates: [] }, []);
    assert.equal("autoModelCandidates" in preset, false);
});

test("applyPresetPatch: contextTriggerPercent와 retryCount 정규화", () => {
    const preset = { uid: "p" };
    applyPresetPatch(preset, { contextTriggerPercent: 5 }, []);
    assert.equal(preset.contextTriggerPercent, 10);
    applyPresetPatch(preset, { contextTriggerPercent: 0 }, []);
    assert.equal("contextTriggerPercent" in preset, false);
    applyPresetPatch(preset, { retryCount: 99 }, []);
    assert.equal(preset.retryCount, 64);
    applyPresetPatch(preset, { retryCount: "" }, []);
    assert.equal("retryCount" in preset, false);
});

test("applyPresetPatch: 고정 토큰과 퍼센트는 하나만 남는다", () => {
    const preset = { uid: "p", contextTriggerPercent: 70 };
    applyPresetPatch(preset, { contextTriggerPercent: 0, contextTriggerTokens: 150_000 }, []);
    assert.equal(preset.contextTriggerTokens, 150_000);
    assert.equal("contextTriggerPercent" in preset, false);

    applyPresetPatch(preset, { contextTriggerPercent: 70, contextTriggerTokens: 0 }, []);
    assert.equal(preset.contextTriggerPercent, 70);
    assert.equal("contextTriggerTokens" in preset, false);

    applyPresetPatch(preset, { contextTriggerPercent: 0, contextTriggerTokens: 0 }, []);
    assert.equal("contextTriggerPercent" in preset, false);
    assert.equal("contextTriggerTokens" in preset, false);
});

test("applyPresetPatch: thinkingLevel은 16자로 자른다", () => {
    const preset = { uid: "p" };
    applyPresetPatch(preset, { thinkingLevel: "x".repeat(40) }, []);
    assert.equal(preset.thinkingLevel.length, 16);
});

// 불변 조건: 에러를 반환하면 preset은 하나도 바뀌지 않는다(검증 후 변경).
test("불변 조건: applyPresetPatch 실패는 원자적이다", () => {
    const cases = [
        { patch: { name: "바뀐이름", profile: "없는프로필" }, profiles: ["a"] },
        { patch: { name: "바뀐이름", model: "m".repeat(201) }, profiles: [] },
        { patch: { model: "m2", thinkingLevel: "low", autoModelCandidates: "배열아님" }, profiles: [] },
    ];
    for (const { patch, profiles } of cases) {
        const preset = { uid: "p", name: "원래이름", profile: "a", model: "m1" };
        const snapshot = JSON.parse(JSON.stringify(preset));
        const error = applyPresetPatch(preset, patch, profiles);
        assert.ok(error?.error, `에러가 나야 함: ${JSON.stringify(patch)}`);
        assert.deepEqual(preset, snapshot, `에러를 반환했는데 변경됨: ${error.error}`);
    }
});

test("addPreset: 기본값을 채우고 배열에 넣는다", () => {
    const config = emptyConfig();
    ensurePresets(config);
    const before = config.modelPresets.length;
    const created = addPreset(config, { name: "새 프리셋", profile: "prof-init" });
    assert.equal(config.modelPresets.length, before + 1);
    assert.equal(created.name, "새 프리셋");
    assert.equal(created.model, "");
    assert.ok(created.uid);
    assert.notEqual(created.uid, "initial");
});

test("불변 조건: addPreset이 만든 uid는 서로 겹치지 않는다", () => {
    const config = emptyConfig();
    ensurePresets(config);
    const uids = new Set();
    for (let i = 0; i < 50; i++) uids.add(addPreset(config, { name: `p${i}` }).uid);
    assert.equal(uids.size, 50);
});

test("removePreset: 마지막 프리셋은 지울 수 없다", () => {
    const config = { modelPresets: [{ uid: "only" }] };
    assert.deepEqual(removePreset(config, "only"), { error: "last_preset" });
    assert.equal(config.modelPresets.length, 1);
});

test("removePreset: 없는 uid는 not_found", () => {
    const config = { modelPresets: [{ uid: "a" }, { uid: "b" }] };
    assert.deepEqual(removePreset(config, "zzz"), { error: "not_found" });
});

test("removePreset: 기본 프리셋을 지우면 다른 프리셋으로 넘어간다", () => {
    const config = { modelPresets: [{ uid: "a" }, { uid: "b" }, { uid: "c" }], defaultModelPreset: "b" };
    assert.deepEqual(removePreset(config, "b"), {});
    assert.equal(config.modelPresets.length, 2);
    assert.notEqual(config.defaultModelPreset, "b");
    assert.ok(config.modelPresets.some((p) => p.uid === config.defaultModelPreset));
});

test("불변 조건: removePreset 후에도 defaultModelPreset은 존재한다", () => {
    for (let removeIdx = 0; removeIdx < 4; removeIdx++) {
        const config = { modelPresets: [{ uid: "a" }, { uid: "b" }, { uid: "c" }, { uid: "d" }], defaultModelPreset: "a" };
        const target = config.modelPresets[removeIdx].uid;
        removePreset(config, target);
        assert.ok(
            config.modelPresets.some((p) => p.uid === config.defaultModelPreset),
            `removeIdx=${removeIdx}에서 기본 프리셋이 사라짐`,
        );
    }
});

test("presetsUsingProfile: 사용 중인 프리셋 수를 센다", () => {
    const config = {
        modelPresets: [
            { uid: "a", profile: "p1" },
            { uid: "b", profile: "p1" },
            { uid: "c", profile: "p2" },
        ],
    };
    assert.equal(presetsUsingProfile(config, "p1"), 2);
    assert.equal(presetsUsingProfile(config, "p2"), 1);
    assert.equal(presetsUsingProfile(config, "p3"), 0);
});

// ── 변이 테스트가 찾은 구멍 ──────────────────────────────

test("characterization: openRouterPins 맵에서 모델별 핀을 읽는다", () => {
    const config = { provider: { id: "openrouter", model: "gpt-4o", openRouterPins: { "gpt-4o": "anthropic" } } };
    assert.equal(presetsOf(config)[0].openRouterPin, "anthropic");
});

test("characterization: 핀이 없으면 openRouterProvider로 떨어진다", () => {
    assert.equal(
        presetsOf({ provider: { model: "m", openRouterPins: { other: "x" }, openRouterProvider: "fallback" } })[0].openRouterPin,
        "fallback",
    );
    assert.equal(presetsOf({ provider: { model: "m", openRouterPins: "문자열", openRouterProvider: "fallback" } })[0].openRouterPin, "fallback");
    assert.equal(presetsOf({ provider: { model: "m", openRouterPins: null, openRouterProvider: "" } })[0].openRouterPin, undefined);
});

test("characterization: openRouterPin은 64자로 자른다", () => {
    const preset = { uid: "p" };
    applyPresetPatch(preset, { openRouterPin: "x".repeat(100) }, []);
    assert.equal(preset.openRouterPin.length, 64);
    applyPresetPatch(preset, { openRouterPin: "  y  " }, []);
    assert.equal(preset.openRouterPin, "y", "앞뒤 공백은 자른 뒤 저장한다");
});

test("characterization: autoModelCandidates는 30개까지만 남긴다", () => {
    const preset = { uid: "p" };
    const many = Array.from({ length: 40 }, (_, i) => `model-${i}`);
    applyPresetPatch(preset, { autoModelCandidates: many }, []);
    assert.equal(preset.autoModelCandidates.length, 30);
    assert.equal(preset.autoModelCandidates[0], "model-0");
    assert.equal(preset.autoModelCandidates[29], "model-29");
});

test("characterization: presetsOf는 uid 없는 항목만 있으면 initial로 떨어진다", () => {
    const list = presetsOf({ modelPresets: [{ name: "uid없음" }] });
    assert.equal(list.length, 1);
    assert.equal(list[0].uid, "initial", "uid 없는 항목을 그대로 쓰면 안 된다");
});

test("characterization: ensurePresets는 기본 프리셋만 고쳐도 true를 돌려준다", () => {
    const config = { modelPresets: [{ uid: "a" }], defaultModelPreset: "없음" };
    assert.equal(ensurePresets(config), true);
    assert.equal(config.defaultModelPreset, "a");
});

test("characterization: removePreset은 지운 자리에 있던 다음 프리셋을 기본으로 삼는다", () => {
    const config = { modelPresets: [{ uid: "a" }, { uid: "b" }, { uid: "c" }], defaultModelPreset: "a" };
    removePreset(config, "a");
    assert.equal(config.defaultModelPreset, "b", "min(idx, length-1) 규칙");
});

test("characterization: 마지막 프리셋을 지우면 바로 앞 프리셋이 기본이 된다", () => {
    const config = { modelPresets: [{ uid: "a" }, { uid: "b" }, { uid: "c" }], defaultModelPreset: "c" };
    removePreset(config, "c");
    assert.equal(config.defaultModelPreset, "b");
});
