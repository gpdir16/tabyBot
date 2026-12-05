import assert from "node:assert/strict";
import test from "node:test";
import { deferIdleCompression, idleWaitMs, requestIdleCompression } from "../../codes/lib/agent/idle-compaction.js";

const NOW = Date.parse("2026-01-01T12:00:00.000Z");

test("반례: 마지막 활동에서 10분이 지나야 유휴 압축을 실행한다", () => {
    assert.equal(idleWaitMs({ lastActivityAt: "2026-01-01T11:51:00.000Z", now: NOW }), 60_000);
    assert.equal(idleWaitMs({ lastActivityAt: "2026-01-01T11:50:00.000Z", now: NOW }), 0);
    assert.equal(idleWaitMs({ lastActivityAt: "2026-01-01T11:00:00.000Z", now: NOW }), 0);
});

test("반례: 마지막 활동 시각을 읽을 수 없으면 유휴로 보지 않는다", () => {
    assert.equal(idleWaitMs({ lastActivityAt: "", now: NOW }), null);
    assert.equal(idleWaitMs({ lastActivityAt: "어제", now: NOW }), null);
    assert.equal(idleWaitMs({ lastActivityAt: null, now: NOW }), null);
});

test("반례: 기록이 없는 대화에는 유휴 압축을 걸지 않는다", () => {
    assert.doesNotThrow(() => {
        requestIdleCompression("00000000-0000-4000-8000-000000000000");
        requestIdleCompression("not-a-uuid");
        requestIdleCompression("");
    });
});

test("불변 조건: 핑이 없는 프로바이더의 유휴 예약은 만료되면 기록을 확인한다", (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    assert.doesNotThrow(() => {
        deferIdleCompression("00000000-0000-4000-8000-000000000000");
        deferIdleCompression("00000000-0000-4000-8000-000000000000");
        t.mock.timers.tick(10 * 60_000);
    });
});
