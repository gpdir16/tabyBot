import assert from "node:assert/strict";
import test from "node:test";
import { toDisplayTurns } from "../../codes/lib/web/conversations.js";

function liveTurnWithSay(text) {
    return [
        {
            at: "2026-01-01T00:00:00.000Z",
            status: "in_progress",
            messages: [
                { role: "user", id: "u1", content: "점검해줘" },
                {
                    role: "assistant",
                    at: "2026-01-01T00:00:01.000Z",
                    content: "",
                    tool_calls: [
                        {
                            id: "t1",
                            type: "function",
                            function: { name: "user_say", arguments: JSON.stringify({ text }) },
                        },
                    ],
                },
                { role: "tool", tool_call_id: "t1", content: '{"ok":true}' },
            ],
        },
    ];
}

test("반례: 진행 중 턴의 중간 발화가 표시 목록에 남는다", () => {
    const turns = toDisplayTurns(liveTurnWithSay("정찰 단계 마쳤습니다"));
    assert.equal(turns.length, 1);
    const texts = turns[0].messages.filter((m) => m.role === "assistant").map((m) => m.content);
    assert.deepEqual(texts, ["정찰 단계 마쳤습니다"]);
});

test("불변 조건: 중간 발화는 턴 안에서 한 번만 나온다", () => {
    const turns = toDisplayTurns(liveTurnWithSay("같은 문장"));
    const texts = turns[0].messages.filter((m) => m.role === "assistant").map((m) => m.content);
    assert.deepEqual(texts, ["같은 문장"]);
});

test("불변 조건: 사용자 메시지는 진행 중에도 표시된다", () => {
    const turns = toDisplayTurns(liveTurnWithSay("아무 말"));
    const users = turns[0].messages.filter((m) => m.role === "user");
    assert.equal(users.length, 1);
});

test("불변 조건: 도구 호출 전 첫 발화도 숨긴다", () => {
    const turns = toDisplayTurns([
        {
            at: "2026-01-02T00:00:00.000Z",
            messages: [
                { role: "user", id: "u1", content: "확인해줘" },
                {
                    role: "assistant",
                    at: "2026-01-02T00:00:01.000Z",
                    content: "먼저 확인하겠습니다.",
                    tool_calls: [{ id: "t1", type: "function", function: { name: "terminal_run", arguments: "{}" } }],
                },
                { role: "tool", tool_call_id: "t1", content: '{"ok":true}' },
                { role: "assistant", at: "2026-01-02T00:00:02.000Z", content: "확인 결과입니다." },
            ],
        },
    ]);
    const texts = turns[0].messages.filter((m) => m.role === "assistant").map((m) => m.content);
    assert.deepEqual(texts, ["확인 결과입니다."]);
});

test("불변 조건: message_break로 나눈 응답은 별도 메시지로 표시된다", () => {
    const turns = toDisplayTurns([
        {
            at: "2026-01-03T00:00:00.000Z",
            messages: [
                {
                    role: "assistant",
                    at: "2026-01-03T00:00:01.000Z",
                    content: "첫 번째 버블입니다.<message_break/>두 번째 버블입니다.",
                },
            ],
        },
    ]);
    const texts = turns[0].messages.filter((m) => m.role === "assistant").map((m) => m.content);
    assert.deepEqual(texts, ["첫 번째 버블입니다.", "두 번째 버블입니다."]);
    assert.deepEqual(
        turns[0].messages.map((m) => m.hideTime),
        [true, undefined],
    );
});

test("불변 조건: 중간 발화 안의 message_break도 별도 버블로 나뉜다", () => {
    const turns = toDisplayTurns([
        {
            at: "2026-01-03T00:00:00.000Z",
            messages: [
                {
                    role: "assistant",
                    at: "2026-01-03T00:00:01.000Z",
                    content: "",
                    tool_calls: [
                        {
                            id: "t1",
                            type: "function",
                            function: { name: "user_say", arguments: JSON.stringify({ text: "하나<message_break />둘" }) },
                        },
                    ],
                },
            ],
        },
    ]);
    const texts = turns[0].messages.filter((m) => m.role === "assistant").map((m) => m.content);
    assert.deepEqual(texts, ["하나", "둘"]);
});

test("반례: 작업 중 도착한 사용자 메시지는 시각 순서대로 표시된다", () => {
    const turns = toDisplayTurns([
        {
            at: "2026-01-04T00:00:00.000Z",
            messages: [
                { role: "user", id: "u1", at: "2026-01-04T00:00:00.000Z", content: "먼저 보낸 메시지" },
                { role: "assistant", at: "2026-01-04T00:00:02.000Z", content: "그 전에 하던 응답" },
                { role: "user", id: "u2", at: "2026-01-04T00:00:01.000Z", content: "작업 중 보낸 메시지" },
                { role: "assistant", at: "2026-01-04T00:00:03.000Z", content: "작업 중 메시지에 대한 응답" },
            ],
        },
    ]);
    assert.deepEqual(
        turns[0].messages.map((m) => [m.role, m.content]),
        [
            ["user", "먼저 보낸 메시지"],
            ["user", "작업 중 보낸 메시지"],
            ["assistant", "그 전에 하던 응답"],
            ["assistant", "작업 중 메시지에 대한 응답"],
        ],
    );
});
