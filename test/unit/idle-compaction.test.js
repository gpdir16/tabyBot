import assert from "node:assert/strict";
import test from "node:test";
import { idleWaitMs } from "../../codes/lib/agent/idle-compaction.js";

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
