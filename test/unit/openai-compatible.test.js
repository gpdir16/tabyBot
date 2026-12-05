import assert from "node:assert/strict";
import test from "node:test";
import { chatCompletions } from "../../codes/lib/llm/openai-compatible.js";

const TOOLS = [
    {
        type: "function",
        function: { name: "read_file", description: "read", parameters: { type: "object", properties: {} } },
    },
];

function recordingClient(sent) {
    return {
        baseURL: "https://example.test/v1",
        chat: {
            completions: {
                create(params) {
                    sent.push(params);
                    return { choices: [{ message: { role: "assistant", content: "ok" }, finish_reason: "stop" }], usage: null, model: "m" };
                },
            },
        },
    };
}

async function send({ tools, tool_choice }) {
    const sent = [];
    await chatCompletions({
        client: recordingClient(sent),
        model: "m",
        messages: [{ role: "user", content: "hi" }],
        tools,
        tool_choice,
        attempts: 1,
    });
    assert.equal(sent.length, 1);
    return sent[0];
}

test("불변 조건: tool_choice가 none이어도 도구 정의는 요청에 남는다", async () => {
    const params = await send({ tools: TOOLS, tool_choice: "none" });
    assert.deepEqual(params.tools, TOOLS);
    assert.equal(params.tool_choice, "none");
});

test("도구가 없으면 tools와 tool_choice를 보내지 않는다", async () => {
    const params = await send({ tool_choice: "none" });
    assert.equal("tools" in params, false);
    assert.equal("tool_choice" in params, false);
});

test("도구가 있으면 tool_choice를 생략한 요청은 auto로 보낸다", async () => {
    const params = await send({ tools: TOOLS });
    assert.deepEqual(params.tools, TOOLS);
    assert.equal(params.tool_choice, "auto");
});
