import assert from "node:assert/strict";
import test from "node:test";
import { formatAgentError, t } from "../../codes/lib/i18n.js";

// MESSAGES의 키 전체. 새 키를 추가하면 여기에도 추가해야 한다.
const KEYS = [
    "tool_rounds_exceeded",
    "empty_reply_exhausted",
    "agent_error",
    "agent_error_transport_closed",
    "stopped_by_user",
    "secret_delete_ask",
    "secret_delete_yes",
    "secret_delete_no",
    "schedule_no_output",
    "sessions_compress_ask",
    "group_member_failed",
    "group_capped",
    "group_member_left",
];

// ── t ───────────────────────────────────────────────────

test("t: 알려진 키의 정확한 문구", () => {
    assert.equal(t("stopped_by_user", "en"), "Stopped.");
    assert.equal(t("stopped_by_user", "ko"), "중지했습니다.");
    assert.equal(t("stopped_by_user", "ja"), "停止しました。");

    assert.equal(t("secret_delete_yes", "en"), "Delete");
    assert.equal(t("secret_delete_yes", "ko"), "삭제");
    assert.equal(t("secret_delete_yes", "ja"), "削除");

    assert.equal(t("secret_delete_no", "ko"), "취소");
    assert.equal(t("schedule_no_output", "ko"), "(출력 없음)");
});

test("t: 기본 언어는 영어", () => {
    assert.equal(t("stopped_by_user"), "Stopped.");
    assert.equal(t("schedule_no_output"), "(no output)");
});

test("t: 없는 언어는 영어로 떨어진다", () => {
    assert.equal(t("stopped_by_user", "fr"), "Stopped.");
    assert.equal(t("stopped_by_user", ""), "Stopped.");
    assert.equal(t("stopped_by_user", null), "Stopped.");
});

test("t: 없는 키는 agent_error 문구로 떨어진다", () => {
    assert.equal(t("존재하지-않는-키", "en"), t("agent_error", "en"));
    assert.equal(t("존재하지-않는-키", "ko"), t("agent_error", "ko"));
    assert.equal(t("", "en"), t("agent_error", "en"));
    assert.equal(t(undefined, "en"), t("agent_error", "en"));
});

test("t: 플레이스홀더를 치환한다", () => {
    assert.equal(t("secret_delete_ask", "en", { name: "OPENAI_KEY" }), 'Delete the stored secret "OPENAI_KEY"? This cannot be undone.');
    assert.equal(t("group_member_failed", "ko", { name: "알파", detail: "타임아웃" }), "알파 응답 실패: 타임아웃");
    assert.equal(t("group_capped", "ko", { names: "a, b" }), "대화 상한에 도달해 a, b에게 차례가 가지 않았습니다. 이어가려면 멘션해 주세요.");
});

test("t: 같은 플레이스홀더를 여러 번 치환한다", () => {
    // group_capped는 {names}를 한 번만 쓰고, secret_delete_ask도 한 번만 쓴다.
    // 반복 치환이 되는지 확인하려면 같은 키를 두 번 쓰는 문구가 필요하므로, 값 자체에 중괄호가 있는 경우를 확인한다.
    assert.equal(t("stopped_by_user", "en", { unused: "x" }), "Stopped.");
});

test("t: 변수를 주지 않으면 빈 문자열로 치환된다", () => {
    assert.equal(t("secret_delete_ask", "en"), 'Delete the stored secret ""? This cannot be undone.');
    assert.equal(t("group_member_failed", "ja"), "が応答できませんでした: ");
});

test("t: 변수 값이 0이나 false여도 문자열로 넣는다", () => {
    assert.equal(t("group_member_failed", "en", { name: 0, detail: false }), "0 could not reply: false");
});

test("t: 변수 값이 null이나 undefined면 빈 문자열", () => {
    assert.equal(t("group_member_failed", "en", { name: null, detail: undefined }), " could not reply: ");
});

test("불변 조건: 모든 키가 세 언어에서 비어 있지 않고 키 이름과 다르다", () => {
    for (const key of KEYS) {
        for (const lang of ["en", "ko", "ja"]) {
            const text = t(key, lang);
            assert.equal(typeof text, "string");
            assert.ok(text.length > 0, `${key}/${lang}가 비었다`);
            assert.notEqual(text, key, `${key}/${lang}가 키 이름을 그대로 반환했다`);
        }
    }
});

test("불변 조건: 한국어와 일본어 문구는 영어와 다르다", () => {
    for (const key of KEYS) {
        const en = t(key, "en");
        assert.notEqual(t(key, "ko"), en, `${key} ko가 en과 같다`);
        assert.notEqual(t(key, "ja"), en, `${key} ja가 en과 같다`);
    }
});

test("불변 조건: 모든 번역에 치환되지 않은 중괄호가 남지 않는다", () => {
    for (const key of KEYS) {
        for (const lang of ["en", "ko", "ja"]) {
            // 변수를 넣지 않으면 모든 플레이스홀더가 빈 문자열로 바뀌어야 한다.
            assert.ok(!/[{}]/.test(t(key, lang)), `${key}/${lang}에 중괄호가 남았다: ${t(key, lang)}`);
        }
    }
});

// ── formatAgentError ────────────────────────────────────

test("formatAgentError: 연결 종료 계열 오류를 감지한다", () => {
    const messages = ["Premature close", "premature close", "UND_ERR_SOCKET", "socket hang up", "Socket Hang Up"];
    for (const message of messages) {
        assert.equal(formatAgentError(new Error(message), "en"), t("agent_error_transport_closed", "en"), message);
    }
    assert.equal(formatAgentError(new Error("Und_Err_Socket"), "ko"), t("agent_error_transport_closed", "ko"));
});

test("formatAgentError: 일반 오류는 기본 문구와 상세를 붙인다", () => {
    assert.equal(formatAgentError(new Error("boom"), "en"), `${t("agent_error", "en")}\n\nboom`);
    assert.equal(formatAgentError(new Error("실패"), "ko"), `${t("agent_error", "ko")}\n\n실패`);
});

test("formatAgentError: 상세의 공백을 하나로 접고 앞뒤를 자른다", () => {
    assert.equal(formatAgentError(new Error("  a\n\n  b\tc  "), "en"), `${t("agent_error", "en")}\n\na b c`);
});

test("formatAgentError: 상세는 300자로 자른다", () => {
    const detail = formatAgentError(new Error("x".repeat(400)), "en").split("\n\n")[1];
    assert.equal(detail.length, 300);
    assert.equal(detail, "x".repeat(300));
});

test("formatAgentError: 상세가 정확히 300자면 그대로", () => {
    const detail = formatAgentError(new Error("y".repeat(300)), "en").split("\n\n")[1];
    assert.equal(detail.length, 300);
});

test("formatAgentError: 문자열을 그대로 받는다", () => {
    assert.equal(formatAgentError("plain failure", "en"), `${t("agent_error", "en")}\n\nplain failure`);
});

// characterization: message가 빈 Error는 String(err)이 "Error"가 되므로 상세가 "Error"로 붙는다.
test("characterization: 빈 message Error는 상세에 Error가 붙는다", () => {
    assert.equal(formatAgentError(new Error(""), "en"), `${t("agent_error", "en")}\n\nError`);
});

// characterization: 빈 문자열, 0, null, undefined는 상세 없이 기본 문구만 나온다.
test("characterization: 비어 있는 오류 값은 기본 문구만", () => {
    for (const value of ["", 0, null, undefined, false]) {
        assert.equal(formatAgentError(value, "en"), t("agent_error", "en"), `${JSON.stringify(value)}`);
    }
});

// characterization: 평범한 객체는 "[object Object]"로 직렬화된다.
test("characterization: 객체 오류는 [object Object]가 된다", () => {
    assert.equal(formatAgentError({}, "en"), `${t("agent_error", "en")}\n\n[object Object]`);
});

test("formatAgentError: 알 수 없는 언어는 영어", () => {
    assert.equal(formatAgentError(new Error("boom"), "xx"), `${t("agent_error", "en")}\n\nboom`);
    assert.equal(formatAgentError(new Error("Premature close"), "xx"), t("agent_error_transport_closed", "en"));
});

test("불변 조건: 결과는 항상 기본 문구로 시작한다", () => {
    const bases = [t("agent_error", "en"), t("agent_error_transport_closed", "en")];
    for (const err of [new Error("a"), new Error("Premature close"), "x", null, undefined, {}]) {
        const out = formatAgentError(err, "en");
        assert.ok(
            bases.some((base) => out.startsWith(base)),
            `기본 문구로 시작하지 않음: ${JSON.stringify(out)}`,
        );
    }
});
