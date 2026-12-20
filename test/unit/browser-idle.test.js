import assert from "node:assert/strict";
import test from "node:test";
import { browserIdleMs, touchBrowserActivity } from "../../codes/lib/web/computer/camofox.js";
import { shouldStopIdleBrowser } from "../../codes/lib/web/computer/stream.js";

test("shouldStopIdleBrowser: 화면 클라이언트와 에이전트 턴이 없고 유휴 시간이 지나야 참이다", () => {
    assert.equal(shouldStopIdleBrowser({ clientCount: 0, agentRunning: false, idleMs: 600_000 }), true);
    assert.equal(shouldStopIdleBrowser({ clientCount: 1, agentRunning: false, idleMs: 600_000 }), false);
    assert.equal(shouldStopIdleBrowser({ clientCount: 0, agentRunning: true, idleMs: 600_000 }), false);
    assert.equal(shouldStopIdleBrowser({ clientCount: 0, agentRunning: false, idleMs: 599_999 }), false);
});

test("browserIdleMs: 마지막 사용 시각 이후 경과 시간을 돌려준다", () => {
    touchBrowserActivity(1_000);
    assert.equal(browserIdleMs(1_000), 0);
    assert.equal(browserIdleMs(601_000), 600_000);
    touchBrowserActivity(2_000);
    assert.equal(browserIdleMs(2_500), 500);
});

test("touchBrowserActivity: 시각을 넘기지 않으면 현재 시각을 쓴다", (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: 5_000 });
    touchBrowserActivity();
    assert.equal(browserIdleMs(), 0);
    t.mock.timers.tick(1_500);
    assert.equal(browserIdleMs(), 1_500);
});
