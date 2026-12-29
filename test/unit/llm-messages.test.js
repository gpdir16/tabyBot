import assert from "node:assert/strict";
import test from "node:test";
import { assistantMessageToPlain, stripReasoning } from "../../codes/lib/llm/messages.js";
import { sanitizeMessagesForApi, sanitizeTextForLlm } from "../../codes/lib/llm/sanitize-messages.js";

// ── assistantMessageToPlain ───────────────────────────────

test("assistantMessageToPlain: null이면 빈 assistant 메시지", () => {
    assert.deepEqual(assistantMessageToPlain(null), { role: "assistant", content: "" });
    assert.deepEqual(assistantMessageToPlain(undefined), { role: "assistant", content: "" });
});

test("assistantMessageToPlain: 도구 호출이 없으면 content 유지", () => {
    assert.deepEqual(assistantMessageToPlain({ content: "안녕" }), { role: "assistant", content: "안녕" });
    assert.deepEqual(assistantMessageToPlain({ content: null }), { role: "assistant", content: "" });
});

test("assistantMessageToPlain: 빈 tool_calls 배열은 도구 호출로 보지 않는다", () => {
    assert.deepEqual(assistantMessageToPlain({ content: "본문", tool_calls: [] }), { role: "assistant", content: "본문" });
});

test("assistantMessageToPlain: 도구 호출을 정규화한다", () => {
    const out = assistantMessageToPlain({
        content: undefined,
        tool_calls: [{ id: "call_1", function: { name: "read", arguments: '{"path":"a"}' } }],
    });
    assert.equal(out.role, "assistant");
    assert.equal(out.content, null);
    assert.deepEqual(out.tool_calls, [{ id: "call_1", type: "function", function: { name: "read", arguments: '{"path":"a"}' } }]);
});

test("assistantMessageToPlain: 객체 인자는 JSON 문자열로 바꾼다", () => {
    const out = assistantMessageToPlain({ tool_calls: [{ id: "c", function: { name: "f", arguments: { a: 1 } } }] });
    assert.equal(out.tool_calls[0].function.arguments, '{"a":1}');
});

test("assistantMessageToPlain: 인자 누락은 빈 객체로 채운다", () => {
    const out = assistantMessageToPlain({ tool_calls: [{ id: "c", function: { name: "f" } }] });
    assert.equal(out.tool_calls[0].function.arguments, "{}");
});

test("assistantMessageToPlain: id나 이름이 없으면 던진다", () => {
    assert.throws(() => assistantMessageToPlain({ tool_calls: [{ id: "c", function: {} }] }), /missing function\.name/);
    assert.throws(() => assistantMessageToPlain({ tool_calls: [{ function: { name: "f" } }] }), /missing id/);
});

test("assistantMessageToPlain: type을 보존한다", () => {
    const out = assistantMessageToPlain({ tool_calls: [{ id: "c", type: "custom", function: { name: "f" } }] });
    assert.equal(out.tool_calls[0].type, "custom");
});

// 불변 조건: 도구 호출이 있으면 content는 반드시 null 또는 문자열/배열이다.
test("불변 조건: content는 문자열, 배열, null 중 하나로 정규화된다", () => {
    for (const content of [undefined, null, "", "text", 0, 42, {}, true]) {
        const out = assistantMessageToPlain({ content, tool_calls: [{ id: "c", function: { name: "f" } }] });
        assert.ok(out.content === null || typeof out.content === "string" || Array.isArray(out.content), `content=${JSON.stringify(content)}`);
    }
});

test("assistantMessageToPlain: 숫자 content는 기본값으로 정규화된다", () => {
    assert.equal(assistantMessageToPlain({ content: 0, tool_calls: [{ id: "c", function: { name: "f" } }] }).content, null);
    assert.equal(assistantMessageToPlain({ content: 0 }).content, "");
    assert.deepEqual(assistantMessageToPlain({ content: [{ type: "text", text: "x" }] }).content, [{ type: "text", text: "x" }]);
});

// ── 추론 필드 중복 제거 ───────────────────────────────────

test("pickReasoning: 우선순위대로 하나만 남긴다", () => {
    const details = [{ type: "reasoning.text", text: "x" }];
    const out = assistantMessageToPlain({ content: "c", reasoning_details: details, reasoning_content: "rc", reasoning: "r" });
    assert.deepEqual(out.reasoning_details, details);
    assert.equal("reasoning_content" in out, false);
    assert.equal("reasoning" in out, false);
});

test("pickReasoning: 빈 배열과 빈 문자열은 무시", () => {
    const out = assistantMessageToPlain({ content: "c", reasoning_details: [], reasoning_content: "", reasoning: "r" });
    assert.equal("reasoning_details" in out, false);
    assert.equal("reasoning_content" in out, false);
    assert.equal(out.reasoning, "r");
});

test("stripReasoning: assistant 메시지에서 추론 필드를 제거한다", () => {
    const message = { role: "assistant", content: "c", reasoning_details: [], reasoning_content: "rc", reasoning: "r" };
    const out = stripReasoning(message);
    assert.equal(out, message, "제자리에서 수정하고 같은 객체를 돌려준다");
    assert.equal("reasoning_details" in message, false);
    assert.equal("reasoning_content" in message, false);
    assert.equal("reasoning" in message, false);
});

test("stripReasoning: user 메시지는 건드리지 않는다", () => {
    const message = { role: "user", reasoning: "r" };
    stripReasoning(message);
    assert.equal(message.reasoning, "r");
});

// ── sanitizeTextForLlm ────────────────────────────────────

test("sanitizeTextForLlm: 특수 토큰을 꺾쇠로 바꾼다", () => {
    assert.equal(sanitizeTextForLlm("<|im_start|>"), "⟨im_start⟩");
    assert.equal(sanitizeTextForLlm("<|endoftext|>"), "⟨endoftext⟩");
});

test("sanitizeTextForLlm: 세로줄이 여러 개면 첫 구간만 매칭된다", () => {
    // 정규식이 [^|\\n]+ 이므로 <|a|b|> 는 통째로 매칭되지 않는다
    assert.equal(sanitizeTextForLlm("<|a|b|>"), "<|a|b|>");
});

test("sanitizeTextForLlm: 라마 채팅 마커를 대괄호로 감싼다", () => {
    assert.equal(sanitizeTextForLlm("[INST]안녕[/INST]"), "[[INST]]안녕[[/INST]]");
    assert.equal(sanitizeTextForLlm("<<SYS>>지시<</SYS>>"), "[<<SYS>>]지시[<</SYS>>]");
});

test("sanitizeTextForLlm: 문자열이 아니면 그대로", () => {
    assert.equal(sanitizeTextForLlm(null), null);
    assert.equal(sanitizeTextForLlm(undefined), undefined);
    assert.equal(sanitizeTextForLlm(123), 123);
    assert.equal(sanitizeTextForLlm(""), "");
});

test("불변 조건: sanitizeTextForLlm은 어떤 입력에도 멱등이다", () => {
    for (const text of [
        "<|im_start|>",
        "<|a|> <|b|>",
        "[INST]",
        "[/INST]",
        "<<SYS>>",
        "<</SYS>>",
        "[INST]안녕[/INST]",
        "<<SYS>>지시<</SYS>>",
        "[[INST]]",
        "[<<SYS>>]",
        "평범한 텍스트",
    ]) {
        const once = sanitizeTextForLlm(text);
        assert.equal(sanitizeTextForLlm(once), once, `입력=${JSON.stringify(text)}`);
    }
});

test("불변 조건: 라마 마커는 두 번 감싸지 않는다", () => {
    assert.equal(sanitizeTextForLlm("[[INST]]"), "[[INST]]");
    assert.equal(sanitizeTextForLlm("[<<SYS>>]"), "[<<SYS>>]");
});

// ── sanitizeMessagesForApi ────────────────────────────────

test("sanitizeMessagesForApi: 배열이 아니면 그대로", () => {
    assert.equal(sanitizeMessagesForApi(null), null);
    assert.equal(sanitizeMessagesForApi("x"), "x");
});

test("sanitizeMessagesForApi: 내부 메타데이터를 제거한다", () => {
    const messages = [
        { role: "user", content: "안녕", at: "2026-01-01T00:00:00Z", id: "m1", queued: true, attachments: [{ name: "a" }], stateUpdate: {} },
    ];
    const [out] = sanitizeMessagesForApi(messages);
    assert.equal("at" in out, false);
    assert.equal("id" in out, false);
    assert.equal("queued" in out, false);
    assert.equal("attachments" in out, false);
    assert.equal("stateUpdate" in out, false);
});

test("sanitizeMessagesForApi: 사용자 메시지에 시각 헤더를 붙인다", () => {
    const [out] = sanitizeMessagesForApi([{ role: "user", content: "안녕", at: "2026-01-01T12:00:00Z" }]);
    assert.ok(Array.isArray(out.content));
    assert.equal(out.content[0].type, "text");
    assert.match(out.content[0].text, /^\[2026-01-01/);
    assert.equal(out.content[1].text, "안녕");
});

test("sanitizeMessagesForApi: assistant 메시지에는 헤더가 없다", () => {
    const [out] = sanitizeMessagesForApi([{ role: "assistant", content: "응답", at: "2026-01-01T12:00:00Z" }]);
    assert.equal(out.content, "응답");
});

test("sanitizeMessagesForApi: 답장 대상 표기를 헤더에 넣고 replyTo 키를 지운다", () => {
    const [out] = sanitizeMessagesForApi([
        {
            role: "user",
            content: "그거 다시",
            at: "2026-01-01T12:00:00Z",
            replyTo: { id: "m0", role: "assistant", name: "알파", text: "결과입니다" },
        },
    ]);
    assert.match(out.content[0].text, /\[Replying to 알파: 결과입니다\]/);
    assert.equal("replyTo" in out, false);
});

test("sanitizeMessagesForApi: 답장 대상 이름이 없으면 역할 이름을 쓴다", () => {
    const [out] = sanitizeMessagesForApi([{ role: "user", content: "응", replyTo: { role: "user", text: "원래 말" } }]);
    assert.ok(out.content[0].text.includes("[Replying to user: 원래 말]"));
});

test("sanitizeMessagesForApi: 답장 대상 문구도 정화한다", () => {
    const [out] = sanitizeMessagesForApi([{ role: "user", content: "응", replyTo: { role: "assistant", name: "a", text: "<|endoftext|>" } }]);
    assert.ok(out.content[0].text.includes("[Replying to a: ⟨endoftext⟩]"));
});

test("sanitizeMessagesForApi: 빈 답장 대상은 표기를 넣지 않는다", () => {
    const [out] = sanitizeMessagesForApi([{ role: "user", content: "응", replyTo: { role: "assistant", text: "  " } }]);
    assert.equal(out.content, "응");
});

test("sanitizeMessagesForApi: 첨부 파일 표기를 헤더에 넣는다", () => {
    const [out] = sanitizeMessagesForApi([
        { role: "user", content: "봐", attachments: [{ id: "abc123", name: "a.png", mime: "image/png", filePath: "/tmp/a.png", relPath: "x" }] },
    ]);
    assert.match(out.content[0].text, /\[attached file: a\.png \(image\/png\) id=abc123\]/);
    assert.equal(JSON.stringify(out).includes("/tmp/a.png"), false);
});

test("sanitizeMessagesForApi: 도구 호출의 ask 메타를 제거한다", () => {
    const [out] = sanitizeMessagesForApi([
        { role: "assistant", tool_calls: [{ id: "c", ask: { q: "?" }, function: { name: "f", arguments: "{}" } }] },
    ]);
    assert.equal("ask" in out.tool_calls[0], false);
    assert.equal(out.tool_calls[0].id, "c");
});

test("sanitizeMessagesForApi: 도구 인자 문자열도 정화한다", () => {
    const [out] = sanitizeMessagesForApi([{ role: "assistant", tool_calls: [{ id: "c", function: { name: "f", arguments: "<|special|>" } }] }]);
    assert.equal(out.tool_calls[0].function.arguments, "⟨special⟩");
});

test("sanitizeMessagesForApi: 이미지 50장까지만 남긴다", () => {
    const content = Array.from({ length: 60 }, () => ({ type: "image_url", image_url: { url: "data:x" } }));
    const [out] = sanitizeMessagesForApi([{ role: "user", content }]);
    const images = out.content.filter((p) => p.type === "image_url").length;
    assert.equal(images, 50);
    assert.ok(out.content.some((p) => p.type === "text" && /removed/.test(p.text || "")));
});

test("sanitizeMessagesForApi: 최신 이미지부터 남긴다", () => {
    const old = Array.from({ length: 5 }, (_, i) => ({ type: "image_url", image_url: { url: `old${i}` } }));
    const recent = Array.from({ length: 50 }, (_, i) => ({ type: "image_url", image_url: { url: `new${i}` } }));
    const out = sanitizeMessagesForApi([
        { role: "user", content: old },
        { role: "user", content: recent },
    ]);
    // 오래된 메시지는 이미지가 모두 빠지고 텍스트(헤더)만 남아 문자열로 접힌다.
    assert.equal(typeof out[0].content, "string", "오래된 메시지의 이미지가 먼저 밀린다");
    assert.equal(out[1].content.filter((p) => p.type === "image_url").length, 50);
});

test("sanitizeMessagesForApi: 이미지가 모두 빠지면 남은 텍스트만 남긴다", () => {
    const oldContent = [
        { type: "text", text: "설명" },
        { type: "image_url", image_url: { url: "x" } },
    ];
    const newer = Array.from({ length: 50 }, () => ({ type: "image_url", image_url: { url: "f" } }));
    const [out] = sanitizeMessagesForApi([
        { role: "user", content: oldContent },
        { role: "user", content: newer },
    ]);
    assert.equal(typeof out.content, "string", "텍스트만 남으면 문자열로 접힌다");
    assert.match(out.content, /설명/);
});

test("불변 조건: 입력 메시지를 변형하지 않는다", () => {
    const messages = [
        { role: "user", content: [{ type: "text", text: "hi" }], at: "2026-01-01T00:00:00Z", id: "m1" },
        { role: "assistant", tool_calls: [{ id: "c", ask: 1, function: { name: "f", arguments: "{}" } }] },
    ];
    const snapshot = JSON.parse(JSON.stringify(messages));
    sanitizeMessagesForApi(messages);
    assert.deepEqual(messages, snapshot);
});

test("불변 조건: 출력에는 내부 전용 키가 남지 않는다", () => {
    const messages = [
        {
            role: "user",
            content: "a",
            at: "2026-01-01T00:00:00Z",
            id: "1",
            queued: true,
            attachments: [],
            replyTo: { role: "assistant", name: "a", text: "x" },
            stateUpdate: { vars: {} },
        },
        { role: "assistant", content: "b", at: "2026-01-01T00:00:00Z", id: "2", queued: false, attachments: [], stateUpdate: {} },
    ];
    for (const out of sanitizeMessagesForApi(messages)) {
        for (const key of ["at", "id", "queued", "attachments", "replyTo", "stateUpdate"]) assert.equal(key in out, false, `남은 키: ${key}`);
        assert.ok(["user", "assistant", "system", "tool"].includes(out.role));
    }
});

// ── 변이 테스트가 찾은 구멍 ──────────────────────────────

test("pickReasoning: 문자열이 아닌 reasoning_content는 무시한다", () => {
    const out = assistantMessageToPlain({ content: "c", reasoning_content: 123, reasoning: "r" });
    assert.equal("reasoning_content" in out, false);
    assert.equal(out.reasoning, "r");
});

test("pickReasoning: 문자열이 아닌 reasoning은 무시한다", () => {
    for (const value of [123, {}, [], true]) {
        const out = assistantMessageToPlain({ content: "c", reasoning: value });
        assert.equal("reasoning" in out, false, `reasoning=${JSON.stringify(value)}`);
    }
});

test("pickReasoning: 배열이 아닌 reasoning_details는 무시한다", () => {
    for (const value of ["문자열", 42, { a: 1 }, true]) {
        const out = assistantMessageToPlain({ content: "c", reasoning_details: value, reasoning: "r" });
        assert.equal("reasoning_details" in out, false, `details=${JSON.stringify(value)}`);
        assert.equal(out.reasoning, "r");
    }
});

test("pickReasoning: 요소가 있는 배열만 reasoning_details로 인정한다", () => {
    const details = [{ type: "reasoning.text", text: "x" }];
    assert.deepEqual(assistantMessageToPlain({ content: "c", reasoning_details: details }).reasoning_details, details);
});

test("pickReasoning: 빈 문자열 reasoning은 무시한다", () => {
    const out = assistantMessageToPlain({ content: "c", reasoning_content: "", reasoning: "" });
    assert.equal("reasoning_content" in out, false);
    assert.equal("reasoning" in out, false);
});

test("불변 조건: 남는 추론 값은 항상 진짜 문자열이거나 비어 있지 않은 배열이다", () => {
    const values = [undefined, null, "", "x", 0, 123, true, {}, [], ["a"]];
    for (const value of values) {
        const out = assistantMessageToPlain({ content: "c", reasoning_details: value, reasoning_content: value, reasoning: value });
        if ("reasoning_details" in out) assert.ok(Array.isArray(out.reasoning_details) && out.reasoning_details.length);
        if ("reasoning_content" in out) assert.equal(typeof out.reasoning_content, "string");
        if ("reasoning" in out) assert.equal(typeof out.reasoning, "string");
    }
});
