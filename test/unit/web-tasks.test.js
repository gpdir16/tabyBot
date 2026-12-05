// 웹 진행 작업 레지스트리(codes/lib/web/tasks.js)의 계약과 정리 동작을 고정한다.
// 작업 등록/해제는 bus로 notices_changed 이벤트를 알리므로, 이벤트 수도 함께 확인한다.
import assert from "node:assert/strict";
import test from "node:test";
import { subscribe } from "../../codes/lib/web/bus.js";
import { listTasks, trackTask } from "../../codes/lib/web/tasks.js";
import { mulberry32 } from "../helpers/property.js";

const FROZEN_NOW = Date.UTC(2026, 0, 2, 3, 4, 5); // 2026-01-02T03:04:05.000Z
const FROZEN_ISO = "2026-01-02T03:04:05.000Z";

// notices_changed 이벤트만 세는 구독자. 테스트가 끝나면 반드시 해제한다.
function watchNoticesChanged(t) {
    const kinds = [];
    const unsubscribe = subscribe((payload) => kinds.push(JSON.parse(payload).type));
    t.after(unsubscribe);
    return () => kinds.filter((kind) => kind === "notices_changed").length;
}

test("listTasks: 진행 중인 작업이 없으면 빈 배열", () => {
    assert.deepEqual(listTasks(), []);
});

test("characterization: trackTask는 작업이 실행되는 동안에만 목록에 노출한다", async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: FROZEN_NOW });
    let during;
    await trackTask("dream", () => {
        during = listTasks();
        // listTasks는 스냅샷이어야 한다. 반환 배열을 비워도 내부 목록은 그대로다.
        during.length = 0;
        assert.equal(listTasks().length, 1);
    });
    assert.deepEqual(listTasks(), []);

    // 첫 호출에서 배열을 비웠으므로 다시 받아 형태를 확인한다.
    await trackTask("dream", () => {
        during = listTasks()[0];
    });
    const { id, ...rest } = during;
    assert.match(id, /^[0-9a-f]{12}$/, "작업 id는 6바이트 16진수여야 한다");
    assert.deepEqual(rest, { kind: "dream", name: "", startedAt: FROZEN_ISO, done: 0, total: 0 });
});

test("trackTask: opts의 total과 name을 그대로 쓰고, 없으면 0과 빈 문자열", async () => {
    const seen = [];
    await trackTask("session_compress", () => {
        seen.push({ ...listTasks()[0] });
    });
    await trackTask(
        "session_review",
        () => {
            seen.push({ ...listTasks()[0] });
        },
        { total: 12, name: "리뷰" },
    );
    await trackTask(
        "dream_sweep",
        () => {
            seen.push({ ...listTasks()[0] });
        },
        { total: undefined, name: undefined },
    );

    assert.equal(seen[0].total, 0);
    assert.equal(seen[0].name, "");
    assert.equal(seen[1].total, 12);
    assert.equal(seen[1].name, "리뷰");
    assert.equal(seen[2].total, 0);
    assert.equal(seen[2].name, "");
});

test("progress: done과 total을 갱신하고 매번 notices_changed를 알린다", async (t) => {
    const noticeCount = watchNoticesChanged(t);
    const snapshots = [];
    await trackTask("session_compress", (progress) => {
        progress(3); // total은 넘기지 않으므로 기존 total(0)을 유지한다
        snapshots.push({ ...listTasks()[0] });
        progress(5, 10);
        snapshots.push({ ...listTasks()[0] });
        progress(6); // 기본값은 호출 시점의 task.total(10)이다
        snapshots.push({ ...listTasks()[0] });
    });

    assert.deepEqual(
        snapshots.map(({ done, total }) => ({ done, total })),
        [
            { done: 3, total: 0 },
            { done: 5, total: 10 },
            { done: 6, total: 10 },
        ],
    );
    // 시작 1회 + 진행 3회 + 종료 1회
    assert.equal(noticeCount(), 5);
    assert.deepEqual(listTasks(), []);
});

test("progress: 같은 값으로 다시 호출하면 목록도 이벤트도 바뀌지 않는다", async (t) => {
    const noticeCount = watchNoticesChanged(t);
    await trackTask("update_check", (progress) => {
        progress(2, 4);
        const before = { ...listTasks()[0] };
        const eventsBefore = noticeCount();

        progress(2, 4);
        assert.deepEqual(listTasks()[0], before);
        assert.equal(noticeCount(), eventsBefore);
    });
});

test("반례: 작업이 끝난 뒤 progress를 호출해도 목록이나 이벤트가 바뀌지 않는다", async (t) => {
    const noticeCount = watchNoticesChanged(t);
    let late;
    await trackTask("update_check", (progress) => {
        late = progress;
    });
    assert.deepEqual(listTasks(), []);
    const eventsAfterEnd = noticeCount();

    late(99, 100);
    assert.deepEqual(listTasks(), []);
    assert.equal(noticeCount(), eventsAfterEnd);
    // 시작 1회 + 종료 1회만 알린다
    assert.equal(eventsAfterEnd, 2);
});

test("trackTask: fn이 돌려준 값을 그대로 돌려준다", async () => {
    const value = { compressed: 2 };
    const result = await trackTask("session_compress", async () => value);
    assert.equal(result, value);
});

test("반례: fn이 동기 예외를 던져도 작업은 목록에서 정리된다", async () => {
    await assert.rejects(
        trackTask("session_review", () => {
            throw new Error("동기 실패");
        }),
        /동기 실패/,
    );
    assert.deepEqual(listTasks(), []);
});

test("반례: fn이 거부하면 그대로 거부하고 작업은 목록에서 정리된다", async () => {
    await assert.rejects(
        trackTask("dream_sweep", () => Promise.reject(new Error("비동기 실패"))),
        /비동기 실패/,
    );
    assert.deepEqual(listTasks(), []);
});

test("불변 조건: 동시에 시작한 작업의 id는 서로 겹치지 않는다", async () => {
    // 시드 고정 난수로 동시 작업 수를 정해 실행마다 같은 시나리오를 만든다.
    const rng = mulberry32(20260102);
    const count = 10 + Math.floor(rng() * 40);
    const ids = [];
    const tasks = Array.from({ length: count }, (_, index) =>
        trackTask(`kind-${index}`, () => {
            // Map의 삽입 순서상 마지막 항목이 방금 시작한 작업이다.
            ids.push(listTasks().at(-1).id);
        }),
    );
    await Promise.all(tasks);

    assert.equal(ids.length, count);
    assert.equal(new Set(ids).size, count, "작업 id가 중복되었다");
    for (const id of ids) assert.match(id, /^[0-9a-f]{12}$/);
    assert.deepEqual(listTasks(), []);
});
