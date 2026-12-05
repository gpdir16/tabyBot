import assert from "node:assert/strict";
import test from "node:test";
import { estimateTextTokens, learnTokenScale, tokenScale } from "../../codes/lib/llm/token-estimate.js";
import { forAll, intGen, textGen } from "../helpers/property.js";

test("estimateTextTokens: 빈 입력은 0", () => {
    assert.equal(estimateTextTokens(""), 0);
    assert.equal(estimateTextTokens(null), 0);
    assert.equal(estimateTextTokens(undefined), 0);
});

test("estimateTextTokens: 순수 아스키 단어는 4~5글자당 1토큰", () => {
    assert.equal(estimateTextTokens("a".repeat(4)), 1);
    assert.equal(estimateTextTokens("a".repeat(8)), 2);
    assert.equal(estimateTextTokens("a".repeat(20)), 5);
});

// 불변 조건: 부동소수점 누적 없이 정확히 계산한다. 정수 가중치를 100으로 나눠 한 번만 올림한다.
test("불변 조건: 아스키 단어 길이 n에서 ceil(n*0.24)와 일치", () => {
    const drifted = [];
    for (let n = 1; n <= 500; n++) if (estimateTextTokens("a".repeat(n)) !== Math.ceil(n * 0.24)) drifted.push(n);
    assert.deepEqual(drifted, [], "부동소수점 드리프트가 남아 있음");
});

test("estimateTextTokens: 서로게이트 쌍은 2코드유닛이지만 1토큰", () => {
    assert.equal(estimateTextTokens("😀"), 1);
    assert.equal(estimateTextTokens("😀😀"), 2);
});

// 불변 조건: 문자열에 문자를 덧붙이면 추정치는 줄지 않는다.
test("불변 조건: 덧붙이기 단조성", () => {
    forAll(textGen({ maxLen: 30 }), (base) => {
        const extra = base.length ? base[0] : "a";
        return estimateTextTokens(base + extra) >= estimateTextTokens(base);
    });
});

// 불변 조건: 추정치는 코드 유닛 수 기준 최소 비용보다 작을 수 없다.
test("불변 조건: 하한 (코드 유닛당 0.12)", () => {
    forAll(textGen({ maxLen: 40 }), (text) => estimateTextTokens(text) >= Math.floor(text.length * 0.12));
});

// 불변 조건: 추정치는 유한한 음이 아닌 정수다.
test("불변 조건: 결과는 음이 아닌 유한 정수", () => {
    forAll(textGen({ maxLen: 40 }), (text) => {
        const n = estimateTextTokens(text);
        return Number.isInteger(n) && n >= 0 && Number.isFinite(n);
    });
});

// 짝이 없는 상위 서로게이트는 다음 문자를 삼키지 않는다.
test("불변 조건: 짝 없는 서로게이트가 다음 문자를 삼키지 않는다", () => {
    const lone = "\uD83D";
    assert.equal(estimateTextTokens(`${lone}가`), 2, "1(서로게이트) + 0.8(한글) = 1.8, 올림 2");
    assert.equal(estimateTextTokens(`${lone}a`), 2, "1 + 0.24 = 1.24, 올림 2");
    assert.equal(estimateTextTokens("\uD83D\uDE00가"), 2, "정상 쌍이면 1 + 0.8 = 1.8, 올림 2");
    assert.equal(estimateTextTokens(`${lone}${lone}`), 2, "짝 없는 서로게이트 둘은 각각 센다");
});

test("learnTokenScale: 표본이 작으면 학습하지 않는다", () => {
    learnTokenScale("test-model-small", 100, 200);
    assert.equal(tokenScale("test-model-small"), 1);
});

test("learnTokenScale: 비율을 [0.5, 3]으로 자른다", () => {
    learnTokenScale("test-model-clamp-high", 100_000, 1_000_000);
    assert.equal(tokenScale("test-model-clamp-high"), 3);

    learnTokenScale("test-model-clamp-low", 100_000, 1);
    assert.equal(tokenScale("test-model-clamp-low"), 0.5);
});

test("learnTokenScale: 지수 이동 평균으로 누적된다", () => {
    learnTokenScale("test-model-ema", 100_000, 200_000); // 2
    learnTokenScale("test-model-ema", 100_000, 100_000); // 1
    assert.ok(Math.abs(tokenScale("test-model-ema") - 1.7) < 1e-9, "2*0.7 + 1*0.3 = 1.7");
});

test("learnTokenScale: 잘못된 입력은 무시한다", () => {
    learnTokenScale("", 100_000, 100_000);
    learnTokenScale(null, 100_000, 100_000);
    learnTokenScale("test-model-invalid", 100_000, 0);
    learnTokenScale("test-model-invalid", 100_000, -5);
    assert.equal(tokenScale("test-model-invalid"), 1);
});

test("불변 조건: 학습된 배율은 항상 [0.5, 3] 안에 있다", () => {
    forAll(
        { gen: (rng) => ({ estimated: 1 + Math.floor(rng() * 500_000), actual: Math.floor(rng() * 2_000_000) }), shrink: () => [] },
        ({ estimated, actual }) => {
            const model = `inv-${estimated}-${actual}`;
            learnTokenScale(model, estimated, actual);
            const scale = tokenScale(model);
            return scale >= 0.5 && scale <= 3;
        },
        { runs: 300 },
    );
});

test("tokenScale: 학습 기록이 없으면 1", () => {
    assert.equal(tokenScale("never-seen-model"), 1);
    assert.equal(tokenScale(undefined), 1);
});

// characterization: 추정치는 입력만의 함수다(전역 상태에 의존하지 않는다)
test("characterization: 학습 배율이 추정치에 영향을 주지 않는다", () => {
    const text = "가".repeat(1000);
    const before = estimateTextTokens(text);
    learnTokenScale("side-effect-check", 100_000, 300_000);
    assert.equal(estimateTextTokens(text), before);
});

test("intGen 자체 점검: 범위를 벗어나지 않는다", () => {
    forAll(intGen(3, 7), (n) => n >= 3 && n <= 7, { runs: 100 });
});

// ── 문자 분류 경계 (변이 테스트가 찾은 구멍) ──────────────
// 가중치: 단어 24, 공백 12, 문장부호 70, 넓은 글자 80 (100으로 나눠 올림)

test("characterization: 아스키 문자 분류 경계", () => {
    // 숫자 0(48)은 단어, 바로 앞 /(47)과 뒤 :(58)은 문장부호
    assert.equal(estimateTextTokens("0".repeat(25)), 6, "숫자는 글자당 0.24");
    assert.equal(estimateTextTokens("/".repeat(10)), 7, "/는 글자당 0.7");
    assert.equal(estimateTextTokens(":".repeat(10)), 7, ":는 글자당 0.7");

    // 대문자 A(65)~Z(90)는 단어, @(64)과 [(91)은 문장부호
    assert.equal(estimateTextTokens("A".repeat(25)), 6);
    assert.equal(estimateTextTokens("Z".repeat(25)), 6);
    assert.equal(estimateTextTokens("@".repeat(10)), 7);
    assert.equal(estimateTextTokens("[".repeat(10)), 7);

    // 소문자 a(97)~z(122)는 단어, `(96)과 {(123)은 문장부호
    assert.equal(estimateTextTokens("a".repeat(25)), 6);
    assert.equal(estimateTextTokens("z".repeat(25)), 6);
    assert.equal(estimateTextTokens("`".repeat(10)), 7);
    assert.equal(estimateTextTokens("{".repeat(10)), 7);
});

test("characterization: 공백류와 문장부호 가중치", () => {
    assert.equal(estimateTextTokens(" ".repeat(50)), 6, "공백은 글자당 0.12");
    assert.equal(estimateTextTokens("\n".repeat(50)), 6);
    assert.equal(estimateTextTokens("\t".repeat(50)), 6);
    assert.equal(estimateTextTokens("\r".repeat(50)), 6);
    assert.equal(estimateTextTokens("!".repeat(10)), 7, "문장부호는 글자당 0.7");
});

test("characterization: 127은 아스키, 128부터 넓은 글자", () => {
    assert.equal(estimateTextTokens("\u007f".repeat(10)), 7, "DEL(127)은 아스키 문장부호");
    assert.equal(estimateTextTokens("\u0080".repeat(10)), 8, "128부터 넓은 글자 0.8");
});

test("characterization: 넓은 글자는 글자당 0.8", () => {
    assert.equal(estimateTextTokens("가".repeat(25)), 20);
    assert.equal(estimateTextTokens("漢".repeat(25)), 20);
    assert.equal(estimateTextTokens("ア".repeat(25)), 20);
});
