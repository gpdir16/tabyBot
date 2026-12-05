import assert from "node:assert/strict";
import test from "node:test";
import { getCompressTriggerTokens, getKeepRecentTokenBudget, resolveCompressTriggerTokens } from "../../codes/lib/agent/context.js";

test("불변 조건: 고정 모드 임계값은 고른 토큰 수 그대로다", () => {
    for (const contextWindow of [128_000, 200_000, 1_000_000]) {
        for (const percent of [50, 75, 90]) {
            for (const fixedTokens of [64_000, 100_000, 150_000]) {
                assert.equal(
                    resolveCompressTriggerTokens({ contextWindow, percent, mode: "fixed", fixedTokens }),
                    fixedTokens,
                    `창 ${contextWindow}, ${percent}%, 고정 ${fixedTokens}`,
                );
            }
        }
    }
});

test("기본값: 200K 창은 150K, 1M 창은 500K, 128K 창은 96K에서 압축한다", () => {
    assert.equal(resolveCompressTriggerTokens({ contextWindow: 200_000, percent: 75 }), 150_000);
    assert.equal(resolveCompressTriggerTokens({ contextWindow: 1_000_000, percent: 75 }), 500_000);
    assert.equal(resolveCompressTriggerTokens({ contextWindow: 128_000, percent: 75 }), 96_000);
});

test("퍼센트 모드: 창의 비율을 그대로 쓰고 상한을 두지 않는다", () => {
    assert.equal(resolveCompressTriggerTokens({ contextWindow: 1_000_000, percent: 75, mode: "percent" }), 750_000);
    assert.equal(resolveCompressTriggerTokens({ contextWindow: 200_000, percent: 50, mode: "percent" }), 100_000);
});

test("고정 모드: 고른 토큰 수가 퍼센트와 무관하게 임계값이 된다", () => {
    assert.equal(resolveCompressTriggerTokens({ contextWindow: 1_000_000, percent: 75, mode: "fixed", fixedTokens: 300_000 }), 300_000);
    assert.equal(resolveCompressTriggerTokens({ contextWindow: 200_000, percent: 50, mode: "fixed", fixedTokens: 150_000 }), 150_000);
    assert.equal(resolveCompressTriggerTokens({ contextWindow: 128_000, percent: 75, mode: "fixed", fixedTokens: 150_000 }), 150_000);
});

test("getCompressTriggerTokens: 프리셋이 고른 고정값은 전역 퍼센트로 깎지 않는다", () => {
    assert.equal(getCompressTriggerTokens({ contextWindow: 200_000 }, { contextTriggerTokens: 150_000 }), 150_000);
    assert.equal(getCompressTriggerTokens({ contextWindow: 200_000 }, { contextTriggerTokens: 200_000 }), 200_000);
    assert.equal(getCompressTriggerTokens({ contextWindow: 1_000_000 }, { contextTriggerPercent: 75, contextTriggerTokens: 0 }), 750_000);
    assert.equal(getCompressTriggerTokens({ contextWindow: 1_000_000 }, { contextTriggerPercent: 75, contextTriggerTokens: 300_000 }), 300_000);
});

test("압축 후 남기는 양은 30K이고, 작은 창에서는 임계값의 절반을 넘지 않는다", () => {
    assert.equal(getKeepRecentTokenBudget({ contextWindow: 200_000 }, { contextTriggerPercent: 75 }), 30_000);
    assert.equal(getKeepRecentTokenBudget({ contextWindow: 1_000_000 }, { contextTriggerPercent: 75 }), 30_000);
    assert.equal(getKeepRecentTokenBudget({ contextWindow: 128_000 }, { contextTriggerPercent: 75 }), 30_000);
    assert.equal(getKeepRecentTokenBudget({ contextWindow: 32_000 }, { contextTriggerPercent: 75 }), 12_000);
});
