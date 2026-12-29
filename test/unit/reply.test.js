import assert from "node:assert/strict";
import test from "node:test";
import { buildPendingUserMessages } from "../../codes/lib/agent/history/messages.js";
import { toDisplayTurns } from "../../codes/lib/web/conversations.js";

const REPLY = { id: "m0", role: "assistant", name: "알파", text: "원래 답변" };

test("불변 조건: 대기 중인 사용자 메시지는 답장 대상을 그대로 유지한다", () => {
    const messages = buildPendingUserMessages([{ id: "m1", text: "이어서", replyTo: REPLY }]);
    assert.deepEqual(messages[0].replyTo, REPLY);
    assert.equal(messages[0].content, "이어서");
});

test("characterization: 답장 대상이 없는 메시지에는 replyTo 키를 넣지 않는다", () => {
    const messages = buildPendingUserMessages([{ id: "m1", text: "그냥" }]);
    assert.equal("replyTo" in messages[0], false);
});

test("불변 조건: 화면용 사용자 메시지는 답장 대상을 유지한다", () => {
    const turns = toDisplayTurns([
        {
            at: "2026-01-01T00:00:00.000Z",
            messages: [{ role: "user", id: "u1", content: "이어서", at: "2026-01-01T00:00:00.000Z", replyTo: REPLY }],
        },
    ]);
    assert.deepEqual(turns[0].messages[0].replyTo, REPLY);
});

test("불변 조건: 같은 문구여도 답장 대상이 다르면 둘 다 표시한다", () => {
    const turns = toDisplayTurns([
        {
            at: "2026-01-01T00:00:00.000Z",
            messages: [
                { role: "user", id: "u1", content: "응", at: "2026-01-01T00:00:00.000Z", replyTo: { role: "assistant", text: "A" } },
                { role: "user", id: "u2", content: "응", at: "2026-01-01T00:00:01.000Z", replyTo: { role: "assistant", text: "B" } },
            ],
        },
    ]);
    const users = turns[0].messages.filter((m) => m.role === "user");
    assert.equal(users.length, 2);
    assert.deepEqual(
        users.map((m) => m.replyTo.text),
        ["A", "B"],
    );
});

test("characterization: 답장 대상까지 같으면 중복 발화를 접는다", () => {
    const turns = toDisplayTurns([
        {
            at: "2026-01-01T00:00:00.000Z",
            messages: [
                { role: "user", id: "u1", content: "응", at: "2026-01-01T00:00:00.000Z", replyTo: REPLY },
                { role: "user", id: "u2", content: "응", at: "2026-01-01T00:00:01.000Z", replyTo: REPLY },
            ],
        },
    ]);
    assert.equal(turns[0].messages.filter((m) => m.role === "user").length, 1);
});
