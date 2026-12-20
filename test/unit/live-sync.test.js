import assert from "node:assert/strict";
import test from "node:test";

const convs = new Map();
const T = { stateCtx: {}, api: {} };
globalThis.window = { Taby: T };

function makeConv(id) {
    const c = {
        id,
        meta: { id },
        loaded: false,
        turns: [],
        turnsSig: "",
        pending: [],
        live: null,
        windowed: true,
        turnsNewer: 0,
        hasOlder: false,
        etag: "",
        windowReplaced: false,
        fetchedAt: 0,
    };
    convs.set(id, c);
    return c;
}

Object.assign(T.stateCtx, {
    state: { currentId: null, offline: false },
    conv: (id) => convs.get(id) || makeConv(id),
    emit: () => undefined,
});

const live = await import("../../codes/public/assets/js/state/live.js");
void live;

function liveOf(id) {
    return convs.get(id).live;
}

test("반례: 오프셋이 어긋난 델타는 기존 텍스트를 지우지 않고 서버 스냅샷으로 복구한다", async () => {
    const c = makeConv("sync-a");
    T.api.conversation = () => ({
        data: {
            running: true,
            live: {
                speaker: null,
                phase: "thinking",
                detail: "",
                elapsedMs: null,
                text: "복구된 텍스트",
                tools: [],
                progress: [],
                intermediate: ["중간 발화"],
                automated: false,
                seq: 7,
            },
            turns: [],
            pendingMessages: [],
        },
        etag: '"e1"',
    });
    T.stateCtx.applyDelta("sync-a", 0, "기존", false);
    assert.equal(T.stateCtx.applyDelta("sync-a", 5, "잘못된 조각", false), false);
    assert.equal(liveOf("sync-a").text, "기존");
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(liveOf("sync-a").text, "복구된 텍스트");
    assert.deepEqual(liveOf("sync-a").intermediate, ["중간 발화"]);
    assert.equal(liveOf("sync-a").seq, 7);
    assert.equal(c.live.seq, 7);
});

test("반례: 더 새로운 이벤트를 이미 받은 라이브에는 낡은 서버 스냅샷을 적용하지 않고 다시 받는다", async () => {
    const c = makeConv("sync-b");
    c.loaded = true;
    T.stateCtx.applyDelta("sync-b", 0, "최신 본문", false);
    T.stateCtx.applyLiveSeq("sync-b", 11);
    let calls = 0;
    T.api.conversation = () => {
        calls += 1;
        return {
            data: {
                running: true,
                live: {
                    speaker: null,
                    phase: "generating",
                    detail: "",
                    elapsedMs: null,
                    text: calls === 1 ? "낡은 본문" : "최신 본문",
                    tools: [],
                    progress: [],
                    intermediate: [],
                    automated: false,
                    seq: calls === 1 ? 10 : 11,
                },
                turns: [],
                pendingMessages: [],
            },
            etag: '"e2"',
        };
    };
    await T.stateCtx.refreshTurns("sync-b");
    assert.equal(c.live.text, "최신 본문");
    assert.equal(c.live.seq, 11);
    await new Promise((resolve) => setTimeout(resolve, 350));
    assert.equal(calls, 2);
    assert.equal(c.live.text, "최신 본문");
});
