import assert from "node:assert/strict";
import test from "node:test";
import { setNoKeepAliveHandler, withCacheKeepAlive, worthScheduledKeepAlive } from "../../codes/lib/llm/cache-keepalive.js";
import { nextProactiveAtFrom, nextTodoRunFromItems } from "../../codes/lib/scheduling/upcoming.js";

function fakeClient(calls) {
    return {
        provider: { id: "github-copilot", type: "github-copilot-oauth", baseURL: "https://example.test", model: "m" },
        complete(args) {
            calls.push(args);
            return { choices: [{ message: { content: "ok" } }] };
        },
    };
}

test("불변 조건: 핑을 지원하지 않는 프로바이더는 캐시키가 있는 호출이 끝나면 유휴 압축을 예약한다", async (t) => {
    const seen = [];
    setNoKeepAliveHandler((key) => seen.push(key));
    t.after(() => setNoKeepAliveHandler(null));

    const calls = [];
    const client = withCacheKeepAlive(fakeClient(calls));
    const response = await client.complete({ messages: [{ role: "user", content: "hi" }], cacheKey: "session-a" });
    await client.complete({ messages: [{ role: "user", content: "hi" }] });

    assert.equal(response.choices[0].message.content, "ok");
    assert.equal(calls.length, 2);
    assert.deepEqual(seen, ["session-a"]);
});

test("worthScheduledKeepAlive: 다음 자동 실행까지 핑이 캐시 미스보다 싸면 유지한다", () => {
    const now = 1_000_000_000;
    const ttl = 180_000;
    assert.equal(worthScheduledKeepAlive({ nextAt: now + 2 * 3600_000, now, ttl, read: 0.02, miss: 1 }), true);
    assert.equal(worthScheduledKeepAlive({ nextAt: now + 2.5 * 3600_000, now, ttl, read: 0.02, miss: 1 }), false);
    assert.equal(worthScheduledKeepAlive({ nextAt: now + 162_000, now, ttl, read: 0.25, miss: 1 }), true);
    assert.equal(worthScheduledKeepAlive({ nextAt: now + 3 * 162_000, now, ttl, read: 0.25, miss: 1 }), false);
    assert.equal(worthScheduledKeepAlive({ nextAt: now, now, ttl, read: 0.02, miss: 1 }), true);
    assert.equal(worthScheduledKeepAlive({ nextAt: null, now, ttl, read: 0.02, miss: 1 }), false);
});

test("nextTodoRunFromItems: 같은 세션에서 실행될 가장 가까운 자동화 시각을 찾는다", () => {
    const now = 1_000_000_000;
    const agents = [
        { id: "main", uuid: "u-main" },
        { id: "stock", uuid: "u-stock" },
    ];
    const items = [
        { status: "open", kind: "cron", nextRunAt: new Date(now + 5000).toISOString(), list: "stock" },
        { status: "open", kind: "every", nextRunAt: new Date(now + 3000).toISOString(), list: "stock" },
        { status: "done", kind: "cron", nextRunAt: new Date(now + 1000).toISOString(), list: "stock" },
        { status: "open", kind: "cron", nextRunAt: new Date(now - 1000).toISOString(), list: "stock" },
        { status: "open", kind: "cron", nextRunAt: new Date(now + 2000).toISOString(), list: "user", assigneeId: "main", conversationId: "u-stock" },
    ];

    assert.equal(nextTodoRunFromItems(items, agents, "u-stock", now), now + 2000);
    assert.equal(nextTodoRunFromItems(items, agents, "u-main", now), null);
    assert.equal(nextTodoRunFromItems([], agents, "u-stock", now), null);
});

test("nextProactiveAtFrom: 활성 시간과 다음 간격을 반영한다", () => {
    const config = { enabled: true, intervalMin: 360, activeStartHour: 8, activeEndHour: 23, timezone: "UTC" };
    const agents = [{ id: "main", uuid: "u-main" }];
    const at = (iso) => Date.parse(iso);

    assert.equal(
        nextProactiveAtFrom({
            agents,
            lastRunAt: { "u-main": at("2026-01-01T10:00:00Z") },
            config,
            sessionKey: "u-main",
            now: at("2026-01-01T10:00:00Z"),
        }),
        at("2026-01-01T16:00:00Z"),
    );
    assert.equal(
        nextProactiveAtFrom({
            agents,
            lastRunAt: { "u-main": at("2026-01-01T20:00:00Z") },
            config,
            sessionKey: "u-main",
            now: at("2026-01-01T20:00:00Z"),
        }),
        at("2026-01-02T08:00:00Z"),
    );
    assert.equal(
        nextProactiveAtFrom({ agents, lastRunAt: {}, config, sessionKey: "u-main", now: at("2026-01-01T10:00:00Z") }),
        at("2026-01-01T16:00:00Z"),
    );
    assert.equal(
        nextProactiveAtFrom({ agents, lastRunAt: {}, config: { ...config, enabled: false }, sessionKey: "u-main", now: at("2026-01-01T10:00:00Z") }),
        null,
    );
    assert.equal(nextProactiveAtFrom({ agents: [], lastRunAt: {}, config, sessionKey: "u-main", now: at("2026-01-01T10:00:00Z") }), null);
});
