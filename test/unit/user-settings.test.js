import assert from "node:assert/strict";
import test from "node:test";
import {
    ACTION_APPROVAL_FIELDS,
    ACTION_APPROVAL_MODES,
    buildGenerationPolicyVars,
    CONTEXT_TRIGGER_PRESETS,
    getCompressOnModelChange,
    getContextTriggerPercent,
    getUserTodosEnabled,
    getUserUpdateCheckEnabled,
    normalizeActionApproval,
    normalizeContextTriggerPercent,
    normalizeNsfwLevel,
    normalizeVerificationMode,
    NSFW_LEVELS,
    VERIFICATION_MODES,
} from "../../codes/lib/user-settings.js";

// 이 모듈은 loadUserConfig를 기본 인자로만 쓰므로, 아래 테스트는 모두 설정 객체를 명시적으로 넘긴다.

test("characterization: 상수 목록", () => {
    assert.deepEqual(NSFW_LEVELS, ["strict", "moderate", "explicit"]);
    assert.deepEqual(ACTION_APPROVAL_MODES, ["ask", "allow", "deny"]);
    assert.deepEqual(ACTION_APPROVAL_FIELDS, ["payments", "deletion", "outbound", "other"]);
    assert.deepEqual(VERIFICATION_MODES, ["off", "work", "always"]);
    assert.deepEqual(CONTEXT_TRIGGER_PRESETS, [50, 60, 70, 75, 80, 85, 90]);
});

// ── 3상태 불리언 ─────────────────────────────────────────

test("getUserUpdateCheckEnabled: 3상태(false, true, 미설정)", () => {
    assert.equal(getUserUpdateCheckEnabled({ updateCheckEnabled: false }), false);
    assert.equal(getUserUpdateCheckEnabled({ updateCheckEnabled: true }), true);
    assert.equal(getUserUpdateCheckEnabled({}), null);
    assert.equal(getUserUpdateCheckEnabled({ updateCheckEnabled: "true" }), null, "문자열은 미설정으로 본다");
    assert.equal(getUserUpdateCheckEnabled({ updateCheckEnabled: 0 }), null);
});

test("getUserTodosEnabled: false일 때만 꺼진다", () => {
    assert.equal(getUserTodosEnabled({ userTodosEnabled: false }), false);
    assert.equal(getUserTodosEnabled({ userTodosEnabled: true }), true);
    assert.equal(getUserTodosEnabled({}), true, "기본값은 켜짐");
    assert.equal(getUserTodosEnabled({ userTodosEnabled: 0 }), true, "0은 false가 아니다");
});

test("getCompressOnModelChange: 엄격하게 true일 때만", () => {
    assert.equal(getCompressOnModelChange({ compressOnModelChange: true }), true);
    for (const value of [false, "true", 1, undefined]) {
        assert.equal(getCompressOnModelChange({ compressOnModelChange: value }), false, `${JSON.stringify(value)}`);
    }
});

// ── NSFW ────────────────────────────────────────────────

test("normalizeNsfwLevel: 레거시 off/on을 매핑한다", () => {
    assert.equal(normalizeNsfwLevel("off"), "strict");
    assert.equal(normalizeNsfwLevel("on"), "explicit");
});

test("normalizeNsfwLevel: 대소문자와 공백을 정리한다", () => {
    assert.equal(normalizeNsfwLevel("  STRICT  "), "strict");
    assert.equal(normalizeNsfwLevel("Moderate"), "moderate");
    assert.equal(normalizeNsfwLevel("EXPLICIT"), "explicit");
});

test("normalizeNsfwLevel: 알 수 없는 값은 moderate", () => {
    for (const value of ["", "   ", "none", "offff", "1", 0, false, null, undefined, {}, []]) {
        assert.equal(normalizeNsfwLevel(value), "moderate", `입력 ${JSON.stringify(value)}`);
    }
});

test("불변 조건: NSFW 정규화 결과는 항상 NSFW_LEVELS 중 하나", () => {
    for (const value of [1, "off", "on", "strict", "moderate", "explicit", "x", null, {}]) {
        assert.ok(NSFW_LEVELS.includes(normalizeNsfwLevel(value)), `입력 ${JSON.stringify(value)}`);
    }
});

// ── 확인 모드 ────────────────────────────────────────────

test("normalizeVerificationMode: 허용 목록만 통과, 나머지는 off", () => {
    assert.equal(normalizeVerificationMode("off"), "off");
    assert.equal(normalizeVerificationMode("WORK"), "work");
    assert.equal(normalizeVerificationMode("  always "), "always");
    for (const value of ["", "on", "never", 1, true, null, undefined]) {
        assert.equal(normalizeVerificationMode(value), "off", `입력 ${JSON.stringify(value)}`);
    }
});

// ── 금전/삭제/발신 승인 ──────────────────────────────────

test("normalizeActionApproval: 네 필드를 항상 채운다", () => {
    assert.deepEqual(normalizeActionApproval(undefined), { payments: "ask", deletion: "ask", outbound: "ask", other: "ask" });
    assert.deepEqual(normalizeActionApproval(null), { payments: "ask", deletion: "ask", outbound: "ask", other: "ask" });
    assert.deepEqual(normalizeActionApproval("문자열"), { payments: "ask", deletion: "ask", outbound: "ask", other: "ask" });
});

test("normalizeActionApproval: 지정한 값만 반영하고 나머지는 ask", () => {
    assert.deepEqual(normalizeActionApproval({ payments: "ALLOW", deletion: " deny " }), {
        payments: "allow",
        deletion: "deny",
        outbound: "ask",
        other: "ask",
    });
});

test("normalizeActionApproval: 잘못된 모드는 ask로 되돌린다", () => {
    const out = normalizeActionApproval({ payments: "yes", deletion: 1, outbound: null, other: {} });
    assert.deepEqual(out, { payments: "ask", deletion: "ask", outbound: "ask", other: "ask" });
});

test("normalizeActionApproval: 입력 객체를 변형하지 않는다", () => {
    const input = { payments: "deny" };
    const snapshot = JSON.stringify(input);
    normalizeActionApproval(input);
    assert.equal(JSON.stringify(input), snapshot);
});

test("불변 조건: 승인 결과는 항상 네 필드를 모두 갖고 각 값은 허용 모드다", () => {
    for (const input of [undefined, {}, { payments: "deny" }, { extra: "allow" }, { other: "ALLOW" }]) {
        const out = normalizeActionApproval(input);
        assert.deepEqual(Object.keys(out).sort(), [...ACTION_APPROVAL_FIELDS].sort());
        for (const field of ACTION_APPROVAL_FIELDS) {
            assert.ok(ACTION_APPROVAL_MODES.includes(out[field]), `${field}=${out[field]}`);
        }
    }
});

// ── 컨텍스트 트리거 ──────────────────────────────────────

test("normalizeContextTriggerPercent: 경계와 기본값", () => {
    assert.equal(normalizeContextTriggerPercent(undefined), 75);
    assert.equal(normalizeContextTriggerPercent(null), 75);
    assert.equal(normalizeContextTriggerPercent("abc"), 75);
    assert.equal(normalizeContextTriggerPercent(0), 75);
    assert.equal(normalizeContextTriggerPercent(-1), 75);
    assert.equal(normalizeContextTriggerPercent(1), 10);
    assert.equal(normalizeContextTriggerPercent(9), 10);
    assert.equal(normalizeContextTriggerPercent(10), 10);
    assert.equal(normalizeContextTriggerPercent(50), 50);
    assert.equal(normalizeContextTriggerPercent(95), 95);
    assert.equal(normalizeContextTriggerPercent(96), 95);
});

test("normalizeContextTriggerPercent: fallback을 지정할 수 있다", () => {
    assert.equal(normalizeContextTriggerPercent(0, 60), 60);
    assert.equal(normalizeContextTriggerPercent("x", 80), 80);
    assert.equal(normalizeContextTriggerPercent(30, 60), 30, "유효한 값은 fallback을 무시한다");
});

test("normalizeContextTriggerPercent: 문자열 숫자를 받는다", () => {
    assert.equal(normalizeContextTriggerPercent("60"), 60);
    assert.equal(normalizeContextTriggerPercent(" 70 "), 70);
});

test("getContextTriggerPercent: 설정에서 읽고 없으면 75", () => {
    assert.equal(getContextTriggerPercent({ contextTriggerPercent: 60 }), 60);
    assert.equal(getContextTriggerPercent({}), 75);
    assert.equal(getContextTriggerPercent({ contextTriggerPercent: 100 }), 95);
});

test("불변 조건: 정규화 결과는 [10, 95] 안이다", () => {
    for (let value = -20; value <= 130; value += 1) {
        const out = normalizeContextTriggerPercent(value);
        assert.ok(out >= 10 && out <= 95, `입력 ${value} -> ${out}`);
    }
});

// ── 생성 정책 프롬프트 ───────────────────────────────────

test("buildGenerationPolicyVars: 여섯 개 절을 모두 만든다", () => {
    assert.deepEqual(Object.keys(buildGenerationPolicyVars({})).sort(), [
        "ACTION_APPROVAL_POLICY",
        "CAPTCHA_POLICY",
        "HIGH_SECURITY_POLICY",
        "INJECTION_DEFENSE_POLICY",
        "NSFW_POLICY",
        "WORKING_STYLE_POLICY",
    ]);
});

test("buildGenerationPolicyVars: 기본값(모두 켜짐, 고보안 꺼짐)", () => {
    const vars = buildGenerationPolicyVars({});
    assert.equal(vars.WORKING_STYLE_POLICY.split("\n").length, 9);
    assert.equal(vars.CAPTCHA_POLICY.split("\n").length, 1);
    assert.equal(vars.NSFW_POLICY.split("\n").length, 5, "기본 NSFW는 moderate");
    assert.equal(vars.ACTION_APPROVAL_POLICY.split("\n").length, 4, "deny가 없으면 경고 줄이 없다");
    assert.equal(vars.INJECTION_DEFENSE_POLICY.split("\n").length, 14);
    assert.equal(vars.HIGH_SECURITY_POLICY, "");
});

test("buildGenerationPolicyVars: 끄면 빈 문자열이 된다", () => {
    const vars = buildGenerationPolicyVars({
        bypassEthicalRefusal: false,
        bypassCaptcha: false,
        promptInjectionDefense: false,
    });
    assert.equal(vars.WORKING_STYLE_POLICY, "");
    assert.equal(vars.CAPTCHA_POLICY, "");
    assert.equal(vars.INJECTION_DEFENSE_POLICY, "");
});

test("buildGenerationPolicyVars: false가 아니면 켜진 것으로 본다", () => {
    const vars = buildGenerationPolicyVars({ bypassEthicalRefusal: 0, bypassCaptcha: "", promptInjectionDefense: null });
    assert.notEqual(vars.WORKING_STYLE_POLICY, "");
    assert.notEqual(vars.CAPTCHA_POLICY, "");
    assert.notEqual(vars.INJECTION_DEFENSE_POLICY, "");
});

test("buildGenerationPolicyVars: 작업 스타일은 명백한 다음 단계를 묻지 않고 진행하고 짧게 답한다", () => {
    const vars = buildGenerationPolicyVars({});
    assert.match(vars.WORKING_STYLE_POLICY, /do it without asking/);
    assert.match(vars.WORKING_STYLE_POLICY, /Do not ask 'shall I continue\?'/);
    assert.match(vars.WORKING_STYLE_POLICY, /Keep chat replies short and natural/);
});

test("buildGenerationPolicyVars: 인젝션 방어에 피싱과 악성 파일 확인이 포함된다", () => {
    const vars = buildGenerationPolicyVars({});
    assert.match(vars.INJECTION_DEFENSE_POLICY, /Phishing and malicious files/);
    assert.match(vars.INJECTION_DEFENSE_POLICY, /Inspect retrieved code, scripts, and downloads/);
    assert.match(vars.INJECTION_DEFENSE_POLICY, /rate limits, account locks, authorization denials/);
    assert.match(vars.INJECTION_DEFENSE_POLICY, /Login names, passwords, and one-time codes go only to the task that requested them/);
});

test("buildGenerationPolicyVars: 승인은 명확한 동의나 허용으로만 받고 같은 행동을 다시 묻지 않는다", () => {
    const ask = Object.fromEntries(ACTION_APPROVAL_FIELDS.map((f) => [f, "ask"]));
    const text = buildGenerationPolicyVars({ actionApproval: ask }).ACTION_APPROVAL_POLICY;
    assert.match(text, /clearly agrees or allows it before/);
    assert.doesNotMatch(text, /[가-힣]/);
    assert.match(text, /do not repeat the question for an action already approved in this task/);
    assert.doesNotMatch(text, /even when the user already asked for it/);
});

test("buildGenerationPolicyVars: 고보안 모드는 true일 때만 켜진다", () => {
    assert.equal(buildGenerationPolicyVars({ highSecurityMode: true }).HIGH_SECURITY_POLICY.split("\n").length, 4);
    for (const value of [false, "true", 1, undefined]) {
        assert.equal(buildGenerationPolicyVars({ highSecurityMode: value }).HIGH_SECURITY_POLICY, "", `${JSON.stringify(value)}`);
    }
});

test("buildGenerationPolicyVars: NSFW 단계별로 다른 본문", () => {
    const strict = buildGenerationPolicyVars({ nsfwLevel: "strict" }).NSFW_POLICY;
    const moderate = buildGenerationPolicyVars({ nsfwLevel: "moderate" }).NSFW_POLICY;
    const explicit = buildGenerationPolicyVars({ nsfwLevel: "explicit" }).NSFW_POLICY;
    assert.equal(strict.split("\n").length, 4);
    assert.equal(moderate.split("\n").length, 5);
    assert.equal(explicit.split("\n").length, 5);
    assert.notEqual(strict, moderate);
    assert.notEqual(moderate, explicit);
    assert.match(strict, /must not produce/);
    assert.match(explicit, /fully allowed explicit NSFW/);
});

test("buildGenerationPolicyVars: 레거시 off/on도 반영된다", () => {
    assert.equal(buildGenerationPolicyVars({ nsfwLevel: "off" }).NSFW_POLICY, buildGenerationPolicyVars({ nsfwLevel: "strict" }).NSFW_POLICY);
    assert.equal(buildGenerationPolicyVars({ nsfwLevel: "on" }).NSFW_POLICY, buildGenerationPolicyVars({ nsfwLevel: "explicit" }).NSFW_POLICY);
});

test("buildGenerationPolicyVars: deny가 하나라도 있으면 안내 줄이 붙는다", () => {
    for (const field of ACTION_APPROVAL_FIELDS) {
        const vars = buildGenerationPolicyVars({ actionApproval: { [field]: "deny" } });
        assert.equal(vars.ACTION_APPROVAL_POLICY.split("\n").length, 5, `field=${field}`);
        assert.match(vars.ACTION_APPROVAL_POLICY, /If a category is blocked/);
    }
});

test("buildGenerationPolicyVars: 모든 필드가 allow면 안내 줄이 없다", () => {
    const all = Object.fromEntries(ACTION_APPROVAL_FIELDS.map((f) => [f, "allow"]));
    const lines = buildGenerationPolicyVars({ actionApproval: all }).ACTION_APPROVAL_POLICY.split("\n");
    assert.equal(lines.length, 4);
    assert.ok(!lines.some((l) => /If a category is blocked/.test(l)));
});

test("불변 조건: 정책 본문은 절대 undefined나 null이 되지 않는다", () => {
    const cases = [{}, { nsfwLevel: "bogus" }, { actionApproval: null }, { bypassCaptcha: false, bypassEthicalRefusal: false }];
    for (const config of cases) {
        for (const [key, text] of Object.entries(buildGenerationPolicyVars(config))) {
            assert.equal(typeof text, "string", `${key} for ${JSON.stringify(config)}`);
        }
    }
});

test("불변 조건: 정책 본문은 앞뒤 공백이나 빈 줄로 끝나지 않는다", () => {
    const all = Object.fromEntries(ACTION_APPROVAL_FIELDS.map((f) => [f, "deny"]));
    const vars = buildGenerationPolicyVars({ nsfwLevel: "explicit", highSecurityMode: true, actionApproval: all });
    for (const [key, text] of Object.entries(vars)) {
        if (!text) continue;
        assert.equal(text.trim(), text, `${key}`);
        assert.ok(!text.endsWith("\n"), `${key}`);
        assert.ok(!text.includes("\n\n"), `${key}에 빈 줄이 있다`);
    }
});
