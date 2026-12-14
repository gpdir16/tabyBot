import assert from "node:assert/strict";
import test from "node:test";

const convs = new Map();
const T = { stateCtx: {}, api: {} };
Object.assign(T.stateCtx, {
    conv: (id) => {
        if (!convs.has(id)) convs.set(id, { id, turns: [], pending: [] });
        return convs.get(id);
    },
    emit: () => undefined,
});
globalThis.window = { Taby: T };
const load = await import("../../codes/public/assets/js/state/live.js");
void load;

function liveOf(id) {
    return convs.get(id).live;
}

test("불변 조건: 도구 실행 직전 첫 발화는 중간발화 목록으로 옮기지 않는다", () => {
    T.stateCtx.applyDelta("c1", 0, "먼저 확인하겠습니다.");
    T.stateCtx.applyStatus("c1", "tools");
    assert.equal(liveOf("c1").text, "먼저 확인하겠습니다.");
    assert.deepEqual(liveOf("c1").intermediate, []);
});

test("불변 조건: 중간발화 도구의 발화는 중간발화 목록에 남는다", () => {
    T.stateCtx.applySay("c2", "정찰 단계 마쳤습니다");
    assert.deepEqual(liveOf("c2").intermediate, ["정찰 단계 마쳤습니다"]);
});
