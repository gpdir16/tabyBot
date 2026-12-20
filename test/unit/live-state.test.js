import assert from "node:assert/strict";
import test from "node:test";
import { getLiveState, recordLiveEvent } from "../../codes/lib/web/live-state.js";

test("불변 조건: 라이브 스냅샷은 상태, 스트리밍, 중간 발화, 진행 단계를 순서대로 반영한다", () => {
    recordLiveEvent({ type: "status", conversationId: "live-a", phase: "generating", seq: 1 });
    recordLiveEvent({ type: "delta", conversationId: "live-a", offset: 0, text: "안녕", seq: 2 });
    recordLiveEvent({ type: "delta", conversationId: "live-a", offset: 2, text: "하세요", seq: 3 });
    recordLiveEvent({ type: "say", conversationId: "live-a", text: "중간 발화", seq: 4 });
    recordLiveEvent({ type: "say", conversationId: "live-a", text: "중간 발화", seq: 5 });
    recordLiveEvent({
        type: "progress",
        conversationId: "live-a",
        steps: [{ title: "첫 단계", done: true }],
        seq: 6,
    });
    recordLiveEvent({ type: "tool_progress", conversationId: "live-a", toolCallId: "t1", name: "file_read", phase: "start", seq: 7 });
    recordLiveEvent({ type: "tool_progress", conversationId: "live-a", toolCallId: "t1", name: "file_read", phase: "end", seq: 8 });
    recordLiveEvent({ type: "status", conversationId: "live-a", phase: "verifying", detail: "check", elapsedMs: 1200, seq: 9 });

    const snapshot = getLiveState("live-a");
    assert.match(snapshot.origin, /^[0-9a-f-]{36}$/);
    assert.deepEqual(
        { ...snapshot, origin: "" },
        {
            origin: "",
            speaker: null,
            phase: "verifying",
            detail: "check",
            elapsedMs: 1200,
            text: "안녕하세요",
            tools: [{ toolCallId: "t1", name: "file_read", phase: "end" }],
            progress: [{ title: "첫 단계", done: true }],
            intermediate: ["중간 발화"],
            automated: false,
            seq: 9,
        },
    );
});

test("반례: 턴 종료 이벤트가 오면 해당 대화의 라이브 스냅샷을 지운다", () => {
    recordLiveEvent({ type: "status", conversationId: "live-b", phase: "generating", seq: 1 });
    recordLiveEvent({ type: "delta", conversationId: "live-b", offset: 0, text: "남으면 안 된다", seq: 2 });
    recordLiveEvent({ type: "turn_done", conversationId: "live-b", seq: 3 });
    assert.equal(getLiveState("live-b"), null);
});

test("불변 조건: 발화자가 바뀌면 이전 발화의 중간 발화와 스트리밍을 새 턴에 섞지 않는다", () => {
    recordLiveEvent({ type: "status", conversationId: "live-c", speaker: "agent-a", phase: "generating", seq: 1 });
    recordLiveEvent({ type: "say", conversationId: "live-c", speaker: "agent-a", text: "에이 발화", seq: 2 });
    recordLiveEvent({ type: "delta", conversationId: "live-c", speaker: "agent-a", offset: 0, text: "에이 답변", seq: 3 });
    recordLiveEvent({ type: "status", conversationId: "live-c", speaker: "agent-b", phase: "thinking", seq: 4 });
    recordLiveEvent({ type: "say", conversationId: "live-c", speaker: "agent-b", text: "비 발화", seq: 5 });

    const snapshot = getLiveState("live-c");
    assert.equal(snapshot.speaker, "agent-b");
    assert.equal(snapshot.phase, "thinking");
    assert.equal(snapshot.text, "");
    assert.deepEqual(snapshot.intermediate, ["비 발화"]);
    assert.equal(snapshot.seq, 5);
});

test("불변 조건: 특정 대화의 스냅샷은 다른 대화와 공유하지 않는다", () => {
    recordLiveEvent({ type: "status", conversationId: "live-d", phase: "generating", seq: 1 });
    recordLiveEvent({ type: "delta", conversationId: "live-d", offset: 0, text: "디 대화", seq: 2 });
    const snapshot = getLiveState("live-d");
    snapshot.text = "변조";
    snapshot.intermediate.push("변조");
    assert.equal(getLiveState("live-d").text, "디 대화");
    assert.deepEqual(getLiveState("live-d").intermediate, []);
    assert.equal(getLiveState("live-e"), null);
});
