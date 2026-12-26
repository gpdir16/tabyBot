import assert from "node:assert/strict";
import test from "node:test";
import { currentSeq, emit, eventsSince } from "../../codes/lib/web/bus.js";

test("불변 조건: 이벤트 로그가 잘려 커서 이후를 복원할 수 없으면 gap으로 알린다", () => {
    for (let i = 0; i < 2005; i += 1) emit({ type: "todo_due", at: "2026-01-01T00:00:00.000Z" });
    const latest = currentSeq();
    assert.equal(latest, 2005);
    const missed = eventsSince(1);
    assert.equal(missed.gap, true);
    assert.equal(missed.events.length, 2000);
    assert.equal(missed.events[0].seq, 6);
    assert.equal(missed.cursor, 2005);
    const fresh = eventsSince(0);
    assert.equal(fresh.gap, false);
    const caughtUp = eventsSince(2005);
    assert.equal(caughtUp.gap, false);
    assert.deepEqual(caughtUp.events, []);
});
