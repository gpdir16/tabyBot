import assert from "node:assert/strict";
import test from "node:test";
import { cancelQueuedAgentWork, scheduleWork } from "../../codes/lib/agent-queue.js";
import { endAgentSession, isAgentSessionRunning } from "../../codes/lib/agent/session.js";

// lanes는 모듈 수준 Map이라 테스트 사이에 샌다. 테스트마다 다른 sessionKey를 쓰고,
// 시작한 작업은 반드시 끝까지 기다려 레인을 비운 뒤 끝낸다.
function deferred() {
    return Promise.withResolvers();
}

// await 대신 즉시 붙여 미처리 거부 경고를 막는다.
function settle(promise) {
    return promise.then(
        (value) => ({ ok: true, value }),
        (error) => ({ ok: false, error }),
    );
}

function cancelled() {
    return { error: "stopped_by_user", queued: true };
}

// ── scheduleWork 기본 동작 ──────────────────────────────

test("scheduleWork: 작업 결과를 그대로 돌려주고 기본 레인은 세션을 만들지 않는다", async () => {
    const value = { result: 1 };
    assert.equal(await scheduleWork("cron", () => value), value);
    assert.equal(isAgentSessionRunning("_"), false);
});

test("scheduleWork: 작업 함수는 scheduleWork 호출 중에 동기적으로 시작된다", () => {
    let started = false;
    const p = scheduleWork("cron", () => {
        started = true;
    });
    assert.equal(started, true);
    return p; // 레인을 비운 채 테스트를 끝낸다
});

test("scheduleWork: user 우선순위에 cancellable이면 세션을 연다", async (t) => {
    t.after(() => endAgentSession("q-user"));
    let seenRunning = null;
    await scheduleWork(
        "user",
        () => {
            seenRunning = isAgentSessionRunning("q-user");
        },
        { sessionKey: "q-user", cancellable: true },
    );
    assert.equal(seenRunning, true, "작업이 시작될 때 이미 세션이 있어야 함");
    // 큐는 세션을 대신 끝내지 않는다. 실행한 작업(runTurn)이 직접 끝낸다.
    assert.equal(isAgentSessionRunning("q-user"), true);
});

test("scheduleWork: user라도 cancellable이 아니면 세션을 열지 않는다", async () => {
    await scheduleWork("user", () => "x", { sessionKey: "q-user-plain" });
    assert.equal(isAgentSessionRunning("q-user-plain"), false);
});

test("scheduleWork: sessionKey가 없으면 cancellable을 무시한다", async () => {
    const gate = deferred();
    const first = scheduleWork("cron", async () => {
        await gate.promise;
        return "first";
    });
    let ran = false;
    const second = scheduleWork(
        "cron",
        () => {
            ran = true;
            return "second";
        },
        { cancellable: true },
    );
    assert.equal(cancelQueuedAgentWork("_"), false, "레인 키가 _면 취소 대상이 아니다");
    gate.resolve();
    assert.deepEqual(await Promise.all([first, second]), ["first", "second"]);
    assert.equal(ran, true, "취소되지 않았으므로 실행된다");
});

// ── 순서와 동시성 ───────────────────────────────────────

test("scheduleWork: 한 번에 하나만 실행하고, user가 대기열 맨 앞으로 온다", async () => {
    const gate = deferred();
    const order = [];
    const blocker = scheduleWork(
        "cron",
        async () => {
            order.push("blocker");
            await gate.promise;
            order.push("blocker-end");
        },
        { sessionKey: "q-order" },
    );
    const cron1 = scheduleWork(
        "cron",
        () => {
            order.push("cron1");
        },
        { sessionKey: "q-order" },
    );
    const user1 = scheduleWork(
        "user",
        () => {
            order.push("user1");
        },
        { sessionKey: "q-order" },
    );
    const cron2 = scheduleWork(
        "cron",
        () => {
            order.push("cron2");
        },
        { sessionKey: "q-order" },
    );
    const user2 = scheduleWork(
        "user",
        () => {
            order.push("user2");
        },
        { sessionKey: "q-order" },
    );

    // 게이트를 열기 전에는 blocker만 시작되어 있어야 한다.
    assert.deepEqual(order, ["blocker"], "동시에 둘이 실행되면 안 된다");
    gate.resolve();
    await Promise.all([blocker, cron1, user1, cron2, user2]);
    // user 두 개는 도착 순서대로 먼저, 나머지는 FIFO.
    assert.deepEqual(order, ["blocker", "blocker-end", "user1", "user2", "cron1", "cron2"]);
});

test("scheduleWork: 앞 작업이 실패해도 레인은 다음 작업을 계속 처리한다", async (t) => {
    const errorMock = t.mock.method(console, "error", () => {
        // 로그가 테스트 출력을 어지럽히지 않게 막는다
    });
    const boom = new Error("큐 실패");
    const failed = await settle(
        scheduleWork(
            "cron",
            () => {
                throw boom;
            },
            { sessionKey: "q-fail" },
        ),
    );
    assert.deepEqual(failed, { ok: false, error: boom });
    // 스택까지 그대로 로그로 남는다
    assert.equal(errorMock.mock.callCount(), 1);
    assert.deepEqual(errorMock.mock.calls[0].arguments, ["Queue work failed:", boom.stack]);

    assert.equal(await scheduleWork("cron", () => "다음", { sessionKey: "q-fail" }), "다음");
});

test("scheduleWork: 비동기 거부와 Error가 아닌 값도 그대로 전파한다", async (t) => {
    const errorMock = t.mock.method(console, "error", () => {
        // 로그가 테스트 출력을 어지럽히지 않게 막는다
    });
    const boom = new Error("비동기 실패");
    const asyncFailed = await settle(scheduleWork("cron", async () => Promise.reject(boom), { sessionKey: "q-fail2" }));
    assert.deepEqual(asyncFailed, { ok: false, error: boom });

    // Error가 아니면 stack이 없으므로 값 자체를 로그로 남긴다.
    const rawFailed = await settle(
        scheduleWork(
            "cron",
            () => {
                throw "문자열 오류";
            },
            { sessionKey: "q-fail3" },
        ),
    );
    assert.deepEqual(rawFailed, { ok: false, error: "문자열 오류" });
    assert.deepEqual(errorMock.mock.calls[1].arguments, ["Queue work failed:", "문자열 오류"]);
});

// ── laneKey ─────────────────────────────────────────────

test("characterization: sessionKey가 chatId보다 우선하고 숫자 키도 문자열로 정규화된다", async () => {
    const gate = deferred();
    const blocker = scheduleWork(
        "cron",
        async () => {
            await gate.promise;
        },
        { sessionKey: 7, chatId: "chat-무시됨" },
    );
    const queued = scheduleWork("cron", () => "q", { sessionKey: 7, chatId: "chat-무시됨", cancellable: true });

    assert.equal(cancelQueuedAgentWork("7"), true, "숫자 sessionKey도 문자열로 정규화된다");
    assert.equal(cancelQueuedAgentWork("chat-무시됨"), false, "chatId 레인은 비어 있다");
    assert.deepEqual((await settle(queued)).value, cancelled());
    gate.resolve();
    await blocker;
});

test("characterization: sessionKey가 빈 문자열이면 chatId로 떨어진다", async (t) => {
    t.after(() => endAgentSession("chat-fallback"));
    const gate = deferred();
    const blocker = scheduleWork(
        "cron",
        async () => {
            await gate.promise;
        },
        { sessionKey: "", chatId: "chat-fallback" },
    );
    const queued = scheduleWork("user", () => "q", { sessionKey: "", chatId: "chat-fallback", cancellable: true });
    assert.equal(cancelQueuedAgentWork("chat-fallback"), true);
    assert.deepEqual((await settle(queued)).value, cancelled());
    gate.resolve();
    await blocker;
    assert.equal(isAgentSessionRunning("chat-fallback"), true, "실행 중이던 레인이 있어 세션은 남는다");
});

// ── cancelQueuedAgentWork ───────────────────────────────

test("cancelQueuedAgentWork: 없는 레인이나 빈 레인은 false", async () => {
    assert.equal(cancelQueuedAgentWork("없는-레인"), false);
    assert.equal(cancelQueuedAgentWork(undefined), false);
    await scheduleWork("cron", () => "끝", { sessionKey: "q-empty" });
    assert.equal(cancelQueuedAgentWork("q-empty"), false, "대기 중인 작업이 없으면 false");
});

test("cancelQueuedAgentWork: cancellable 항목만 취소하고 나머지는 그대로 실행한다", async (t) => {
    t.after(() => endAgentSession("q-cancel"));
    const gate = deferred();
    const order = [];
    const blocker = scheduleWork(
        "cron",
        async () => {
            await gate.promise;
            order.push("blocker-end");
        },
        { sessionKey: "q-cancel", cancellable: true },
    );
    const cancellableCron = settle(scheduleWork("cron", () => "cron", { sessionKey: "q-cancel", cancellable: true }));
    const plain = scheduleWork(
        "cron",
        () => {
            order.push("plain");
            return "plain";
        },
        { sessionKey: "q-cancel" },
    );
    const cancellableUser = settle(scheduleWork("user", () => "user", { sessionKey: "q-cancel", cancellable: true }));

    assert.equal(cancelQueuedAgentWork("q-cancel"), true);
    const settled = await Promise.all([cancellableCron, cancellableUser]);
    assert.deepEqual(
        settled.map((r) => r.value),
        [cancelled(), cancelled()],
        "취소된 작업은 거부가 아니라 stopped_by_user로 resolve된다",
    );
    assert.deepEqual(order, [], "취소되지 않은 작업도 앞 작업이 끝나기 전에는 시작하지 않는다");

    gate.resolve();
    await blocker;
    assert.equal(await plain, "plain", "cancellable이 아닌 작업은 살아남아 실행된다");
    assert.deepEqual(order, ["blocker-end", "plain"]);
});

test("characterization: 실행 중인 작업이 있으면 취소해도 세션을 끝내지 않는다", async (t) => {
    t.after(() => endAgentSession("q-running"));
    const gate = deferred();
    const running = scheduleWork(
        "user",
        async () => {
            await gate.promise;
            return "실행됨";
        },
        { sessionKey: "q-running", cancellable: true },
    );
    const queued = settle(scheduleWork("cron", () => "대기", { sessionKey: "q-running", cancellable: true }));

    assert.equal(cancelQueuedAgentWork("q-running"), true);
    assert.deepEqual((await queued).value, cancelled());
    // 레인이 실행 중이라 endAgentSession을 부르지 않는다(실행 중인 턴이 끝낼 책임).
    assert.equal(isAgentSessionRunning("q-running"), true);
    gate.resolve();
    assert.equal(await running, "실행됨");
    // 작업이 끝나도 큐가 세션을 정리하지는 않는다.
    assert.equal(isAgentSessionRunning("q-running"), true);
});

test("cancelQueuedAgentWork: 두 번째 호출은 false이고, 취소 후 레인을 다시 쓸 수 있다", async (t) => {
    t.after(() => endAgentSession("q-reuse"));
    const gate = deferred();
    const blocker = scheduleWork(
        "cron",
        async () => {
            await gate.promise;
        },
        { sessionKey: "q-reuse", cancellable: true },
    );
    const queued = settle(scheduleWork("cron", () => "q", { sessionKey: "q-reuse", cancellable: true }));
    assert.equal(cancelQueuedAgentWork("q-reuse"), true);
    assert.equal(cancelQueuedAgentWork("q-reuse"), false, "이미 취소된 항목은 다시 세지 않는다");
    gate.resolve();
    await blocker;
    // 취소 이후 같은 키로 새 작업을 예약하면 정상 실행된다(세션은 기존 것을 재사용한다).
    assert.equal(await scheduleWork("user", () => "재사용", { sessionKey: "q-reuse", cancellable: true }), "재사용");
    assert.equal((await queued).value.error, "stopped_by_user");
});

test("불변 조건: 대기열에 작업이 남아 있으면 레인은 실행 중이므로 취소가 세션을 끝내지 않는다", async (t) => {
    t.after(() => endAgentSession("q-invariant"));
    const gate = deferred();
    const blocker = scheduleWork(
        "user",
        async () => {
            await gate.promise;
        },
        { sessionKey: "q-invariant", cancellable: true },
    );
    // 대기 중인 cancellable 작업이 있는 동안에는 항상 running 상태다.
    for (let i = 0; i < 3; i++) {
        const queued = settle(scheduleWork("cron", () => i, { sessionKey: "q-invariant", cancellable: true }));
        assert.equal(isAgentSessionRunning("q-invariant"), true, `i=${i}`);
        assert.equal(cancelQueuedAgentWork("q-invariant"), true, `i=${i}`);
        assert.deepEqual((await queued).value, cancelled(), `i=${i}`);
        assert.equal(isAgentSessionRunning("q-invariant"), true, `i=${i}: 실행 중이므로 세션 유지`);
    }
    gate.resolve();
    await blocker;
});
