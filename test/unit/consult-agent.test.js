import assert from "node:assert/strict";
import test from "node:test";
import { toolDefinitionsForContext } from "../../codes/lib/agent/tool-registry.js";
import {
    buildColleaguePrompt,
    buildColleagueQuestionMessages,
    colleagueToolDefinitions,
    consultAgentToolDefinitions,
    executeAskColleague,
    executeConsultAgent,
    validateConsultTarget,
} from "../../codes/lib/tools/consult-agent.js";

test("validateConsultTarget: 자기 상담, 경로 반복, 깊이 초과를 거부한다", () => {
    assert.equal(validateConsultTarget({ callerId: "main", targetId: "main" }), "cannot consult yourself");
    assert.equal(
        validateConsultTarget({ callerId: "stock", targetId: "main", consultPath: ["main", "stock"] }),
        "cannot loop back to an agent already in this conversation",
    );
    assert.equal(
        validateConsultTarget({ callerId: "stock", targetId: "school", consultDepth: 2, consultPath: ["main", "stock"] }),
        "consult_agent depth limit reached",
    );
    assert.equal(validateConsultTarget({ callerId: "main", targetId: "stock", consultPath: ["main"] }), null);
    assert.equal(validateConsultTarget({ callerId: "main", targetId: "stock", consultDepth: 1, consultPath: [] }), null);
});

test("buildColleaguePrompt: 동료 관계와 역질문 도구를 알리고 작업을 붙인다", () => {
    assert.equal(
        buildColleaguePrompt({ caller: { name: "tabyBot" }, callerId: "main", task: "잔액 기준으로 판단해 줘" }),
        [
            "[Colleague message from tabyBot]",
            "You work with tabyBot as peers. You both already know the user and shared context; only your specialties differ.",
            "Use your own memory, history, workspace, skills, and tools. If you need something only tabyBot knows, such as what the user just sent or an attachment, ask with ask_colleague and continue after the answer.",
            "If another agent's specialty fits better, you may consult them too. Give the requesting agent what it needs to tell the user. Do not greet the user and do not address the user directly.",
            "-----",
            "잔액 기준으로 판단해 줘",
        ].join("\n"),
    );
});

test("buildColleagueQuestionMessages: 호출 중인 도구 호출에 질문 결과를 붙이고 다른 대기 호출도 채운다", () => {
    const messages = [
        { role: "system", content: "rules" },
        { role: "user", content: "질문" },
        {
            role: "assistant",
            content: null,
            tool_calls: [
                { id: "c1", type: "function", function: { name: "consult_agent", arguments: "{}" } },
                { id: "c2", type: "function", function: { name: "terminal_run", arguments: "{}" } },
            ],
        },
    ];
    const previous = [{ question: "전 질문", answer: "전 답" }];
    const out = buildColleagueQuestionMessages(
        { messages, toolCall: { id: "c1" } },
        { target: { name: "주식" }, question: "잔액이 얼마야?", previous },
    );

    assert.equal(messages.length, 3);
    assert.equal(out.length, 5);
    assert.deepEqual(out.slice(0, 3), messages);
    assert.deepEqual(out[3], {
        role: "tool",
        tool_call_id: "c1",
        content: JSON.stringify({
            colleague: "주식",
            question: "잔액이 얼마야?",
            previous,
            instruction: "Answer your colleague's question in plain text. Do not call tools.",
        }),
    });
    assert.deepEqual(out[4], {
        role: "tool",
        tool_call_id: "c2",
        content: JSON.stringify({
            status: "pending",
            note: "This call has not finished yet. Answer your colleague's question without it.",
        }),
    });
});

test("buildColleagueQuestionMessages: 이미 결과가 있는 호출은 다시 채우지 않는다", () => {
    const messages = [
        {
            role: "assistant",
            content: null,
            tool_calls: [
                { id: "c1", type: "function", function: { name: "consult_agent", arguments: "{}" } },
                { id: "c2", type: "function", function: { name: "terminal_run", arguments: "{}" } },
            ],
        },
        { role: "tool", tool_call_id: "c1", content: '{"ok":true}' },
    ];
    const out = buildColleagueQuestionMessages({ messages, toolCall: { id: "c2" } }, { target: { name: "주식" }, question: "질문" });

    assert.equal(out.length, 3);
    assert.deepEqual(out[1], messages[1]);
    assert.equal(out[2].tool_call_id, "c2");
});

test("buildColleagueQuestionMessages: 도구 호출을 찾지 못하면 사용자 메시지로 질문을 붙인다", () => {
    const out = buildColleagueQuestionMessages(
        { messages: [{ role: "user", content: "원래 질문" }], toolCall: { id: "missing" } },
        { target: { name: "주식" }, question: "잔액이 얼마야?" },
    );

    assert.equal(out.length, 2);
    assert.equal(
        out[1].content,
        [
            "Your colleague 주식 asks you a follow-up question while working on your request.",
            "Answer briefly and directly using everything you already know. Do not call tools and do not address the user.",
            "",
            "잔액이 얼마야?",
        ].join("\n"),
    );
});

test("executeAskColleague: 상담 중이 아니거나 질문이 비면 거부하고 질문을 전달한다", async () => {
    assert.deepEqual(await executeAskColleague("ask_colleague", { question: "질문" }, {}), {
        error: "ask_colleague only works while answering another agent's request",
    });
    assert.deepEqual(await executeAskColleague("ask_colleague", { question: "  " }, { colleague: { ask: () => ({}) } }), {
        error: "question is required",
    });
    const seen = [];
    const result = await executeAskColleague(
        "ask_colleague",
        { question: " 잔액이 얼마야? " },
        {
            colleague: {
                ask: (question) => {
                    seen.push(question);
                    return { answer: "90,570원" };
                },
            },
        },
    );
    assert.deepEqual(seen, ["잔액이 얼마야?"]);
    assert.deepEqual(result, { answer: "90,570원" });
});

test("executeConsultAgent: 필수 인자가 없으면 상대를 찾기 전에 거부한다", async () => {
    assert.deepEqual(await executeConsultAgent("consult_agent", {}, {}), { error: "agent is required" });
    assert.deepEqual(await executeConsultAgent("consult_agent", { agent: "stock" }, {}), { error: "message is required" });
});

test("toolDefinitionsForContext: 상담 중에는 사용자 대화 도구를 감추고 ask_colleague를 더한다", () => {
    const definitions = [
        { type: "function", function: { name: "user_say" } },
        { type: "function", function: { name: "user_ask" } },
        { type: "function", function: { name: "report_progress" } },
        { type: "function", function: { name: "secret_request" } },
        { type: "function", function: { name: "terminal_run" } },
    ];
    assert.deepEqual(toolDefinitionsForContext(definitions, { consult: false }), definitions);
    const consult = toolDefinitionsForContext(definitions, { consult: true });
    assert.deepEqual(
        consult.map((definition) => definition.function.name),
        ["terminal_run", "ask_colleague"],
    );
});

test("consult_agent와 ask_colleague 도구 정의가 동료 관계를 설명한다", () => {
    const consult = consultAgentToolDefinitions[0].function;
    assert.equal(consult.name, "consult_agent");
    assert.match(consult.description, /already know the user and shared context/);
    assert.match(consult.description, /follow-up questions/);
    assert.match(consult.parameters.properties.message.description, /Do not restate the user's background/);
    assert.deepEqual(consult.parameters.required, ["agent", "message"]);
    const colleague = colleagueToolDefinitions[0].function;
    assert.equal(colleague.name, "ask_colleague");
    assert.match(colleague.description, /agent who requested this collaboration/);
});
