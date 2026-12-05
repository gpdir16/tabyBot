import assert from "node:assert/strict";
import test from "node:test";
import { setNoKeepAliveHandler, withCacheKeepAlive } from "../../codes/lib/llm/cache-keepalive.js";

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
