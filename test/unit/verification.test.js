import assert from "node:assert/strict";
import test from "node:test";
import { runVerification, sanitizeVerification, shouldVerifyTurn, resolveVerificationMode } from "../../codes/lib/agent/verification.js";
import { RECOVERY_PROMPT } from "../../codes/lib/agent/history/messages.js";

function captureLlm(reply) {
    const capture = { args: null };
    const message = typeof reply === "string" ? { role: "assistant", content: reply } : reply;
    return {
        capture,
        complete: (args) => {
            capture.args = args;
            return Promise.resolve({ choices: [{ message }], usage: { prompt_tokens: 11, completion_tokens: 3 } });
        },
    };
}

function promptOf(capture) {
    return capture.args.messages[1].content;
}

test("resolveVerificationMode: 에이전트 설정이 전역 설정을 덮어쓴다", () => {
    assert.equal(resolveVerificationMode({ verificationMode: "always" }, { verificationMode: "off" }), "always");
    assert.equal(resolveVerificationMode({ verificationMode: "off" }, { verificationMode: "work" }), "off");
    assert.equal(resolveVerificationMode({}, { verificationMode: "work" }), "work");
    assert.equal(resolveVerificationMode({ verificationMode: "" }, { verificationMode: "invalid" }), "off");
    assert.equal(resolveVerificationMode(null, { verificationMode: "always" }), "always");
});

test("shouldVerifyTurn: 모드별 판정과 완료 주장 감지", () => {
    assert.equal(shouldVerifyTurn("off", { workToolCallCount: 3, finalText: "Done" }), false);
    assert.equal(shouldVerifyTurn("always", { workToolCallCount: 0, finalText: "" }), true);
    assert.equal(shouldVerifyTurn("unknown", { workToolCallCount: 0, finalText: "Done" }), false);
    assert.equal(shouldVerifyTurn("work", { workToolCallCount: 1, finalText: "hello" }), true);
    assert.equal(shouldVerifyTurn("work", { workToolCallCount: 0, finalText: "hello" }), false);
    for (const text of [
        "I tested it",
        "test passed",
        "I deploy it",
        "I deployed it",
        "installed cleanly",
        "I fixed it",
        "수정했어",
        "確認しました",
    ]) {
        assert.equal(shouldVerifyTurn("work", { workToolCallCount: 0, finalText: text }), true, text);
    }
    assert.equal(shouldVerifyTurn("work", { workToolCallCount: 0, finalText: "```js\n// done\n```\nHere is an example." }), false);
    assert.equal(shouldVerifyTurn("work", { workToolCallCount: 0, finalText: "I did not finish it." }), false);
});

test("sanitizeVerification: 상태 검증과 문제 목록 정규화", () => {
    assert.equal(sanitizeVerification(null), null);
    assert.equal(sanitizeVerification({ status: "bogus" }), null);
    assert.deepEqual(sanitizeVerification({ status: "passed", issues: [{ type: "lie", summary: "x" }] }), { status: "passed", issues: [] });
    assert.deepEqual(sanitizeVerification({ status: "failed", issues: [{ type: "unknown", summary: "  a  " }, { summary: "" }, null] }), {
        status: "failed",
        issues: [{ type: "other", summary: "a" }],
    });
    const long = sanitizeVerification({ status: "failed", issues: [{ type: "lie", summary: "x".repeat(500) }] });
    assert.equal(long.issues[0].summary.length, 400);
    const many = sanitizeVerification({
        status: "failed",
        issues: Array.from({ length: 10 }, (_, i) => ({ type: "lie", summary: `issue ${i}` })),
    });
    assert.equal(many.issues.length, 8);
    assert.deepEqual(many.issues[0], { type: "lie", summary: "issue 0" });
    assert.equal(sanitizeVerification({ status: "error", issues: [] }).status, "error");
});

test("runVerification: 이전 대화 맥락과 이번 턴 요청 및 도구 근거를 구분해 보낸다", async () => {
    const llm = captureLlm('{"pass": true, "issues": []}');
    const messages = [
        { role: "system", content: "MAIN_SYSTEM_PROMPT_SECRET" },
        { role: "user", content: "내 프로젝트는 pnpm을 써" },
        { role: "assistant", content: "pnpm으로 기억하겠습니다." },
        { role: "user", content: "내가 쓴 패키지 매니저가 뭐라고 했지?" },
        {
            role: "assistant",
            content: "",
            tool_calls: [{ id: "call1", type: "function", function: { name: "file_read", arguments: '{"path":"package.json"}' } }],
        },
        { role: "tool", tool_call_id: "call1", content: '{"error":"ENOENT"}' },
        { role: "assistant", content: "pnpm이라고 하셨습니다." },
    ];
    const verdict = await runVerification({
        llm,
        messages,
        finalText: "pnpm이라고 하셨습니다.",
        currentIndex: 3,
        language: "ko",
    });
    assert.equal(verdict.status, "passed");
    assert.deepEqual(verdict.issues, []);
    assert.equal(llm.capture.args.messages.length, 2);
    assert.match(llm.capture.args.messages[0].content, /Conversation before this turn|conversation before this turn/);
    assert.equal(llm.capture.args.tool_choice, "none");
    assert.equal(llm.capture.args.stream, false);
    assert.equal(Object.hasOwn(llm.capture.args, "cacheKey"), false);
    const prompt = promptOf(llm.capture);
    assert.match(prompt, /## Conversation before this turn\nUser: 내 프로젝트는 pnpm을 써\nAssistant: pnpm으로 기억하겠습니다\./);
    assert.match(prompt, /## User request\(s\) this turn\n\n내가 쓴 패키지 매니저가 뭐라고 했지\?/);
    assert.match(prompt, /## Tool calls and results in this turn\n\n- file_read\(\{"path":"package\.json"\}\)\n {2}result: \{"error":"ENOENT"\}/);
    assert.match(prompt, /## Final answer under review\n\npnpm이라고 하셨습니다\./);
    assert.match(prompt, /Write issue summaries in Korean\./);
    assert.equal(prompt.includes("MAIN_SYSTEM_PROMPT_SECRET"), false);
});

test("runVerification: 이전 턴 도구 결과와 긴 대화가 이번 턴 요청과 근거를 밀어내지 않는다", async () => {
    const llm = captureLlm('{"pass": true, "issues": []}');
    const history = [{ role: "system", content: "MAIN" }];
    for (let i = 0; i < 30; i += 1) {
        history.push({ role: "user", content: `old user ${i} ${"가".repeat(600)}` });
        history.push({
            role: "assistant",
            content: "",
            tool_calls: [{ id: `old-${i}`, type: "function", function: { name: "file_read", arguments: "{}" } }],
        });
        history.push({ role: "tool", tool_call_id: `old-${i}`, content: "OLD_EVIDENCE" });
        history.push({ role: "assistant", content: `latest earlier answer ${i}` });
    }
    const messages = [
        ...history,
        { role: "user", content: "CURRENT_REQUEST_MARKER" },
        {
            role: "assistant",
            content: "",
            tool_calls: [{ id: "now", type: "function", function: { name: "file_write", arguments: '{"path":"x"}' } }],
        },
        { role: "tool", tool_call_id: "now", content: "CURRENT_EVIDENCE" },
        { role: "assistant", content: "CURRENT_FINAL_MARKER" },
    ];
    await runVerification({ llm, messages, finalText: "CURRENT_FINAL_MARKER", currentIndex: history.length });
    const prompt = promptOf(llm.capture);
    assert.match(prompt, /## User request\(s\) this turn\n\nCURRENT_REQUEST_MARKER/);
    assert.match(prompt, /result: CURRENT_EVIDENCE/);
    assert.match(prompt, /latest earlier answer 29/);
    assert.match(prompt, /\[earlier conversation omitted\]/);
    const currentEvidence = prompt.split("## Tool calls and results in this turn\n\n")[1].split("\n\n## ")[0];
    assert.equal(currentEvidence.includes("OLD_EVIDENCE"), false);
    assert.match(currentEvidence, /CURRENT_EVIDENCE/);
    assert.match(prompt, /## Final answer under review\n\nCURRENT_FINAL_MARKER/);
});

test("runVerification: 자동화 턴 사이에 낀 예전 사용자 질문이 이번 턴 요청으로 들어가지 않는다", async () => {
    const llm = captureLlm('{"pass": true, "issues": []}');
    const messages = [
        { role: "system", content: "MAIN" },
        { role: "user", content: "삼성전자 35만원대 회복 가능성" },
        { role: "assistant", content: "삼성전자 35만원대 회복 가능성은 낮아 보입니다." },
        {
            role: "user",
            content: "[tabybot-scheduled] Automatic proactive check-in, not a user message.\n\nLook for stocks the user watches.",
        },
        {
            role: "assistant",
            content: "",
            tool_calls: [{ id: "q1", type: "function", function: { name: "terminal_run", arguments: '{"command":"quote BTQ"}' } }],
        },
        { role: "tool", tool_call_id: "q1", content: '{"ok":true,"stdout":"BTQ $2.49 -14.1%"}' },
        { role: "assistant", content: "BTQ는 2.49달러입니다." },
    ];
    await runVerification({
        llm,
        messages,
        finalText: "BTQ는 2.49달러입니다.",
        currentIndex: 3,
        language: "ko",
    });
    const prompt = promptOf(llm.capture);
    const request = prompt.split("## User request(s) this turn\n\n")[1].split("\n\n## ")[0];
    assert.match(request, /\[tabybot-scheduled\] Automatic proactive check-in/);
    assert.equal(request.includes("삼성전자 35만원대 회복 가능성"), false);
    assert.match(
        prompt,
        /## Conversation before this turn\nUser: 삼성전자 35만원대 회복 가능성\nAssistant: 삼성전자 35만원대 회복 가능성은 낮아 보입니다\./,
    );
    assert.match(prompt, /result: \{"ok":true,"stdout":"BTQ \$2\.49 -14\.1%"\}/);
});

test("runVerification: 이전 턴 도구 결과를 맥락 증거로 보내고 시간에 따라 바뀌는 정보는 이번 턴 근거를 요구한다", async () => {
    const llm = captureLlm('{"pass": true, "issues": []}');
    const messages = [
        { role: "system", content: "MAIN" },
        { role: "user", content: "package.json의 foo 버전 확인해줘" },
        {
            role: "assistant",
            content: "",
            tool_calls: [{ id: "read1", type: "function", function: { name: "file_read", arguments: '{"path":"package.json"}' } }],
        },
        { role: "tool", tool_call_id: "read1", content: '{"dependencies":{"foo":"1.2.3"}}' },
        { role: "assistant", content: "foo 버전은 1.2.3입니다." },
        { role: "user", content: "내가 쓰는 foo 버전이 뭐였지?" },
        { role: "assistant", content: "1.2.3입니다." },
    ];
    await runVerification({
        llm,
        messages,
        finalText: "1.2.3입니다.",
        currentIndex: 5,
        language: "ko",
    });
    const prompt = promptOf(llm.capture);
    const systemPrompt = llm.capture.args.messages[0].content;
    assert.match(prompt, /## Conversation before this turn\nUser: package\.json의 foo 버전 확인해줘/);
    assert.match(prompt, /Tool: file_read\(\{"path":"package\.json"\}\) => \{"dependencies":\{"foo":"1\.2\.3"\}\}/);
    assert.match(prompt, /Assistant: foo 버전은 1\.2\.3입니다\./);
    assert.match(prompt, /## User request\(s\) this turn\n\n내가 쓰는 foo 버전이 뭐였지\?/);
    assert.match(systemPrompt, /stable facts that do not change over time/);
    assert.match(systemPrompt, /Do not use earlier turns as proof of state or facts that may have changed since then/);
    assert.match(systemPrompt, /If an earlier assistant answer conflicts with an earlier tool result, trust the tool result/);
});

test("runVerification: 배열 content 응답과 코드 펜스 및 앞뒤 설명이 있는 JSON을 읽는다", async () => {
    const arrayLlm = captureLlm({
        role: "assistant",
        content: [{ type: "text", text: '{"pass": false, "issues": [{"type": "fake_success", "summary": "근거 없음"}]}' }],
    });
    const first = await runVerification({
        llm: arrayLlm,
        messages: [
            { role: "system", content: "main" },
            { role: "user", content: "do it" },
            { role: "assistant", content: "done" },
        ],
        finalText: "done",
    });
    assert.equal(first.status, "failed");
    assert.deepEqual(first.issues, [{ type: "fake_success", summary: "근거 없음" }]);

    const proseLlm = captureLlm(
        '설명 {not json} 뒤:\n```json\n{"pass": false, "issues": [{"type": "hallucination", "summary": "bad {claim}"}]}\n```\n끝',
    );
    const second = await runVerification({
        llm: proseLlm,
        messages: [
            { role: "system", content: "main" },
            { role: "user", content: "do it" },
            { role: "assistant", content: "done" },
        ],
        finalText: "done",
    });
    assert.deepEqual(second.issues, [{ type: "hallucination", summary: "bad {claim}" }]);
});

test("runVerification: 잘못된 응답과 문제 없는 실패는 오류 상태 또는 기본 문제로 처리한다", async () => {
    const llm = captureLlm('{"pass": "true"}');
    const invalid = await runVerification({
        llm,
        messages: [
            { role: "user", content: "hi" },
            { role: "assistant", content: "hello" },
        ],
        finalText: "hello",
    });
    assert.equal(invalid.status, "error");
    assert.deepEqual(invalid.issues, []);
    assert.deepEqual(invalid.usage, { prompt_tokens: 11, completion_tokens: 3 });

    const genericKo = await runVerification({
        llm: captureLlm('{"pass": false, "issues": []}'),
        messages: [
            { role: "user", content: "hi" },
            { role: "assistant", content: "hello" },
        ],
        finalText: "hello",
        language: "ko",
    });
    assert.equal(genericKo.status, "failed");
    assert.deepEqual(genericKo.issues, [{ type: "other", summary: "검증에서 문제가 발견됐지만 설명이 없습니다." }]);

    const genericEn = await runVerification({
        llm: captureLlm('{"pass": false, "issues": [{"type": "bogus", "summary": "x"}]}'),
        messages: [
            { role: "user", content: "hi" },
            { role: "assistant", content: "hello" },
        ],
        finalText: "hello",
        language: "unknown",
    });
    assert.deepEqual(genericEn.issues, [{ type: "other", summary: "x" }]);
});

test("runVerification: 복구 실행은 중단된 같은 작업의 요청과 도구 결과를 이번 턴 근거로 본다", async () => {
    const llm = captureLlm('{"pass": true, "issues": []}');
    const messages = [
        { role: "system", content: "MAIN" },
        { role: "user", content: "파일 A를 만들어" },
        {
            role: "assistant",
            content: null,
            tool_calls: [{ id: "c1", type: "function", function: { name: "file_write", arguments: '{"path":"A"}' } }],
        },
        { role: "tool", tool_call_id: "c1", content: '{"ok":true}' },
        { role: "user", content: RECOVERY_PROMPT },
        { role: "assistant", content: "파일 A를 만들었습니다." },
    ];
    await runVerification({
        llm,
        messages,
        finalText: "파일 A를 만들었습니다.",
        currentIndex: 4,
        language: "ko",
    });
    const prompt = promptOf(llm.capture);
    assert.match(prompt, /## User request\(s\) this turn\n\n파일 A를 만들어/);
    assert.match(prompt, /- file_write\(\{"path":"A"\}\)\n {2}result: \{"ok":true\}/);
    assert.equal(prompt.includes("Internal continuation instruction"), false);
    assert.equal(prompt.includes("## Conversation before this turn\nUser:"), false);
});

test("runVerification: user_say 표시와 결과 없는 호출을 프롬프트에 반영한다", async () => {
    const llm = captureLlm('{"pass": true, "issues": []}');
    const messages = [
        { role: "system", content: "MAIN" },
        { role: "user", content: "작업해" },
        {
            role: "assistant",
            content: "",
            tool_calls: [
                { id: "s1", type: "function", function: { name: "user_say", arguments: '{"text":"시작합니다"}' } },
                { id: "p1", type: "function", function: { name: "report_progress", arguments: '{"steps":["x"]}' } },
                { id: "m1", type: "function", function: { name: "file_read", arguments: '{"path":"a"}' } },
            ],
        },
        { role: "assistant", content: "끝" },
    ];
    await runVerification({ llm, messages, finalText: "끝", language: "ko" });
    const prompt = promptOf(llm.capture);
    assert.match(prompt, /## Messages shown to the user during the turn\n시작합니다/);
    assert.match(prompt, /- file_read\(\{"path":"a"\}\)\n {2}result: No result recorded\./);
    assert.equal(prompt.includes("report_progress"), false);
});

test("runVerification: 도구 결과가 길면 결과마다 자르고 전체 근거 예산을 넘으면 나머지를 표시한다", async () => {
    const llm = captureLlm('{"pass": true, "issues": []}');
    const messages = [
        { role: "system", content: "MAIN" },
        { role: "user", content: "작업해" },
        {
            role: "assistant",
            content: "",
            tool_calls: Array.from({ length: 20 }, (_, i) => ({
                id: `b${i}`,
                type: "function",
                function: { name: "file_read", arguments: `{"path":"${i}"}` },
            })),
        },
        ...Array.from({ length: 20 }, (_, i) => ({ role: "tool", tool_call_id: `b${i}`, content: "z".repeat(3100) })),
        { role: "assistant", content: "끝" },
    ];
    await runVerification({ llm, messages, finalText: "끝", language: "ko" });
    const prompt = promptOf(llm.capture);
    assert.match(prompt, /result: z{3000}\n\[truncated\]/);
    assert.match(prompt, /\[more evidence omitted\]/);
});

test("runVerification: 첨부와 대화 중 질문을 맥락에 남기고 중단 신호와 오류를 처리한다", async (t) => {
    const llm = captureLlm('{"pass": true, "issues": []}');
    const messages = [
        { role: "system", content: "MAIN" },
        { role: "user", content: "첨부 확인", attachments: [{ name: "a.png" }] },
        { role: "assistant", content: "__SILENT__" },
        {
            role: "assistant",
            content: "",
            tool_calls: [{ id: "q1", type: "function", function: { name: "user_ask", arguments: '{"question":"어느 파일?"}' } }],
        },
        { role: "tool", tool_call_id: "q1", content: "a.png" },
        { role: "user", content: "현재 작업" },
        { role: "assistant", content: "완료" },
    ];
    await runVerification({ llm, messages, finalText: "완료", currentIndex: 5 });
    const prompt = promptOf(llm.capture);
    assert.match(prompt, /User: 첨부 확인\n\[attached: a\.png\]/);
    assert.match(prompt, /Assistant: 어느 파일\?/);
    assert.equal(prompt.includes("__SILENT__"), false);

    const warn = t.mock.method(console, "warn", () => undefined);
    const failing = {
        complete: () => {
            throw new Error("boom");
        },
    };
    const failed = await runVerification({
        llm: failing,
        messages: [{ role: "user", content: "hi" }],
        finalText: "hi",
    });
    assert.equal(failed.status, "error");
    assert.equal(failed.usage, null);
    assert.equal(warn.mock.callCount(), 1);

    const aborted = {
        complete: () => {
            throw Object.assign(new Error("aborted"), { name: "AbortError" });
        },
    };
    const result = await runVerification({
        llm: aborted,
        messages: [{ role: "user", content: "hi" }],
        finalText: "hi",
        signal: new AbortController().signal,
    });
    assert.deepEqual(result, { aborted: true });
});
