import assert from "node:assert/strict";
import test from "node:test";
import { applySelfImprovementPatch, getReviewConfig } from "../../codes/lib/self-improvement.js";

test("getReviewConfig: 기본값은 도구 16회 이상", () => {
    assert.deepEqual(getReviewConfig({}, {}), { enabled: true, minToolCalls: 16 });
});

test("getReviewConfig: 사용자 설정이 에이전트 설정보다 우선한다", () => {
    const user = { selfImprovement: { review: { enabled: false, minToolCalls: 32 } } };
    const agent = { dreaming: { reviewEnabled: true, reviewMinToolCalls: 8 } };
    assert.deepEqual(getReviewConfig(user, agent), { enabled: false, minToolCalls: 32 });
});

test("getReviewConfig: 사용자 설정이 없으면 에이전트 설정을 쓴다", () => {
    const agent = { dreaming: { reviewEnabled: false, reviewMinToolCalls: 8 } };
    assert.deepEqual(getReviewConfig({}, agent), { enabled: false, minToolCalls: 8 });
});

test("applySelfImprovementPatch: 리뷰 기준은 8~100 범위로 잘린다", () => {
    for (const [input, expected] of [
        [8, 8],
        [16, 16],
        [32, 32],
        [1, 8],
        [100, 100],
        [500, 100],
    ]) {
        const target = {};
        assert.equal(applySelfImprovementPatch(target, { review: { minToolCalls: input } }), null);
        assert.equal(target.review.minToolCalls, expected, String(input));
    }
});

test("applySelfImprovementPatch: 잘못된 입력을 거부한다", () => {
    assert.equal(applySelfImprovementPatch({}, null), "invalid_self_improvement");
    assert.equal(applySelfImprovementPatch({}, { review: { minToolCalls: "abc" } }), "invalid_self_improvement");
    assert.equal(applySelfImprovementPatch({}, { dreaming: { cron: "not a cron" } }), "invalid_cron");
    assert.equal(applySelfImprovementPatch({}, { dreaming: { timezone: "Mars/Olympus" } }), "invalid_timezone");
});

test("applySelfImprovementPatch: 리뷰 사용 여부를 불리언으로 저장한다", () => {
    const target = {};
    assert.equal(applySelfImprovementPatch(target, { review: { enabled: 0 } }), null);
    assert.equal(target.review.enabled, false);
});
