import assert from "node:assert/strict";
import test from "node:test";
import { createAuthGate, presentedToken } from "../../codes/lib/web/http/auth.js";

function urlOf(pathAndQuery = "/") {
    return new URL(`http://localhost${pathAndQuery}`);
}

function reqOf(method = "GET", headers = {}) {
    return { method, headers };
}

// verify 호출을 기록하고 "good"만 통과시키는 게이트를 만든다.
function gateOf(overrides = {}) {
    const calls = [];
    const authorized = createAuthGate({
        enabled: () => true,
        verify: (token) => {
            calls.push(token);
            return token === "good";
        },
        ...overrides,
    });
    return { authorized, calls };
}

// ── presentedToken ──────────────────────────────────────

test("characterization: Authorization: Bearer 토큰을 가장 먼저 쓴다", () => {
    const cases = [
        ["Bearer tok", "tok"],
        ["Bearer  tok", "tok"],
        ["Bearer tok   ", "tok"],
        ["Bearer B ear", "B ear"],
        ["Bearer ", ""],
        ["bearer tok", ""],
        ["BEARER tok", ""],
        ["Bearer", ""],
        ["Bearer\ttok", ""],
        ["  Bearer tok", ""],
        ["Basic tok", ""],
        ["", ""],
    ];
    for (const [header, expected] of cases) {
        assert.equal(presentedToken(urlOf("/"), reqOf("GET", { authorization: header })), expected, `authorization=${JSON.stringify(header)}`);
    }
});

test("http-auth: 쿼리 토큰은 GET 요청에만 쓴다", () => {
    const url = urlOf("/api/state?token=query");
    assert.equal(presentedToken(url, reqOf("GET", {})), "query");
    assert.equal(presentedToken(url, reqOf("HEAD", {})), "query");
    assert.equal(presentedToken(url, reqOf("POST", {})), "");
    assert.equal(presentedToken(url, reqOf("DELETE", {})), "");
});

test("http-auth: Bearer가 우선이고 x-tabybot-token이 그다음, 쿼리가 마지막이다", () => {
    const url = urlOf("/?token=query");
    assert.equal(presentedToken(url, reqOf("GET", { authorization: "Bearer header", "x-tabybot-token": "alt" })), "header");
    assert.equal(presentedToken(url, reqOf("GET", { "x-tabybot-token": "alt" })), "alt");
    assert.equal(presentedToken(url, reqOf("GET", {})), "query");
    assert.equal(presentedToken(urlOf("/"), reqOf("GET", {})), "");
});

test("반례: 'Bearer ' 뒤가 비면 쿼리 토큰을 보지 않고 빈 문자열로 끝난다", () => {
    // slice(7)이 ""가 되어 폴백 자체를 타지 않는다.
    assert.equal(presentedToken(urlOf("/?token=query"), reqOf("GET", { authorization: "Bearer " })), "");
    assert.equal(presentedToken(urlOf("/?token=query"), reqOf("GET", { authorization: "Bearer   " })), "");
});

test("presentedToken: x-tabybot-token은 공백을 다듬지 않고 문자열로 바꾼다", () => {
    const cases = [
        [" tok ", " tok "],
        [123, "123"],
        [true, "true"],
    ];
    for (const [value, expected] of cases) {
        assert.equal(presentedToken(urlOf("/"), reqOf("GET", { "x-tabybot-token": value })), expected, `값=${JSON.stringify(value)}`);
    }
});

test("반례: x-tabybot-token이 0이나 빈 문자열이면 쿼리로 떨어진다", () => {
    // 거짓인 값은 헤더가 없는 것으로 취급한다.
    assert.equal(presentedToken(urlOf("/?token=query"), reqOf("GET", { "x-tabybot-token": 0 })), "query");
    assert.equal(presentedToken(urlOf("/?token=query"), reqOf("GET", { "x-tabybot-token": "" })), "query");
    assert.equal(presentedToken(urlOf("/"), reqOf("GET", { "x-tabybot-token": 0 })), "");
});

test("presentedToken: 쿼리 token 파라미터를 해석한다", () => {
    const cases = [
        ["/?token=q", "q"],
        ["/?token=", ""],
        ["/?token=a&token=b", "a"],
        ["/?token=a%20b", "a b"],
        ["/?other=1", ""],
        ["/", ""],
    ];
    for (const [path, expected] of cases) {
        assert.equal(presentedToken(urlOf(path), reqOf("GET", {})), expected, `url=${path}`);
    }
});

test("반례: req.headers가 없으면 TypeError를 던진다", () => {
    assert.equal(presentedToken(urlOf("/"), {}), "");
    assert.equal(presentedToken(urlOf("/?token=q"), { headers: { authorization: null } }), "q");
    assert.equal(presentedToken(urlOf("/"), { headers: { authorization: undefined } }), "");
});

// ── createAuthGate: 비활성 상태 ─────────────────────────

test("createAuthGate: 인자가 없거나 enabled가 거짓이면 전부 통과한다", () => {
    const requests = [reqOf("GET", {}), reqOf("POST", {}), reqOf("DELETE", {})];
    for (const req of requests) {
        assert.equal(createAuthGate()(urlOf("/api/state"), req), true, `기본 게이트 method=${req.method}`);
        assert.equal(createAuthGate({ enabled: () => false })(urlOf("/api/state"), req), true, `비활성 게이트 method=${req.method}`);
    }
});

test("반례: enabled가 불리언이면 함수가 아니므로 인증이 꺼진 것으로 본다", () => {
    const authorized = createAuthGate({ enabled: true, verify: () => false });
    assert.equal(authorized(urlOf("/api/state"), reqOf("POST", {})), false);
    assert.equal(createAuthGate({ enabled: true, verify: () => true })(urlOf("/api/state"), reqOf("POST", { authorization: "Bearer t" })), true);
});

test("반례: createAuthGate(null)은 설정을 읽다가 TypeError를 던진다", () => {
    const authorized = createAuthGate(null);
    assert.equal(authorized(urlOf("/api/state"), reqOf("POST", {})), true);
});

test("createAuthGate: enabled는 생성 시점에 캡처되어 이후 교체는 무시된다", () => {
    const auth = { enabled: () => true, verify: () => false };
    const authorized = createAuthGate(auth);
    auth.enabled = () => false;
    assert.equal(authorized(urlOf("/api/state"), reqOf("POST", {})), false);
});

test("createAuthGate: enabled는 요청마다 다시 평가된다", () => {
    let enabled = false;
    const authorized = createAuthGate({ enabled: () => enabled, verify: () => true });
    assert.equal(authorized(urlOf("/api/state"), reqOf("POST", {})), true, "꺼져 있을 때");
    enabled = true;
    assert.equal(authorized(urlOf("/api/state"), reqOf("POST", {})), false, "켜진 뒤에는 토큰이 필요하다");
});

// ── createAuthGate: 공개 경로 ───────────────────────────

test("createAuthGate: PWA 셸 경로는 인증이 켜져 있어도 verify 없이 공개된다", () => {
    const paths = ["/sw.js", "/manifest.webmanifest", "/assets/icons/icon-192.png", "/assets/icons/"];
    for (const path of paths) {
        const { authorized, calls } = gateOf();
        assert.equal(authorized(urlOf(path), reqOf("POST", {})), true, `path=${path}`);
        assert.deepEqual(calls, [], `path=${path}: verify를 부르면 안 된다`);
    }
});

test("createAuthGate: PWA 접두사는 경계와 대소문자를 지킨다", () => {
    const { authorized, calls } = gateOf({ verify: () => false });
    const hidden = ["/assets/icons", "/assets/icons-old/x.png", "/sw.js.map", "/Assets/icons/x.png", "/manifest.webmanifest.json", "/assets/iconsx"];
    for (const path of hidden) {
        assert.equal(authorized(urlOf(path), reqOf("POST", {})), false, `path=${path}`);
    }
    assert.deepEqual(calls, [], "토큰이 없으므로 verify는 불리지 않는다");
});

test("createAuthGate: GET과 HEAD는 /api/ 밖에서 공개된다", () => {
    const allowed = [
        ["GET", "/"],
        ["GET", "/index.html?x=1"],
        ["HEAD", "/app.js"],
        ["GET", "/api-docs"],
    ];
    for (const [method, path] of allowed) {
        assert.equal(gateOf().authorized(urlOf(path), reqOf(method, {})), true, `${method} ${path}`);
    }

    const denied = [
        ["GET", "/api/state"],
        ["HEAD", "/api/state"],
        ["POST", "/"],
        ["DELETE", "/sw"],
        ["get", "/"],
    ];
    for (const [method, path] of denied) {
        assert.equal(gateOf().authorized(urlOf(path), reqOf(method, {})), false, `${method} ${path}`);
    }
    // method가 아예 없는 요청도 GET으로 보지 않는다
    assert.equal(gateOf().authorized(urlOf("/"), { headers: {} }), false);
});

test("반례: GET /api 는 '/api/' 접두사가 아니라서 공개된다", () => {
    assert.equal(gateOf().authorized(urlOf("/api"), reqOf("GET", {})), false);
    assert.equal(gateOf().authorized(urlOf("/api/"), reqOf("GET", {})), false);
    assert.equal(gateOf().authorized(urlOf("/apix"), reqOf("GET", {})), true);
});

test("createAuthGate: 공개 API 목록은 경로가 정확히 같을 때만 적용된다", () => {
    const publicPaths = ["/api/health", "/internal/public"];
    const { authorized, calls } = gateOf({ publicPaths, verify: () => false });
    assert.equal(authorized(urlOf("/api/health"), reqOf("POST", {})), true);
    assert.equal(authorized(urlOf("/internal/public"), reqOf("POST", {})), true);
    assert.equal(authorized(urlOf("/api/health?probe=1"), reqOf("POST", {})), true, "쿼리는 경로에 포함되지 않는다");
    assert.equal(authorized(urlOf("/api/health/x"), reqOf("POST", {})), false);
    assert.equal(authorized(urlOf("/api/health/"), reqOf("POST", {})), false);
    assert.equal(authorized(urlOf("/internal/private"), reqOf("POST", {})), false);
    assert.deepEqual(calls, []);
});

test("반례: publicPaths가 배열이 아니면 통째로 무시된다", () => {
    const authorized = createAuthGate({ enabled: () => true, verify: () => true, publicPaths: "/api/health" });
    assert.equal(authorized(urlOf("/api/health"), reqOf("POST", {})), false);
});

test("createAuthGate: 생성 뒤에 publicPaths 배열을 바꿔도 반영되지 않는다", () => {
    const publicPaths = [];
    const authorized = createAuthGate({ enabled: () => true, verify: () => true, publicPaths });
    publicPaths.push("/late");
    assert.equal(authorized(urlOf("/late"), reqOf("POST", {})), false);
});

// ── createAuthGate: 토큰 검증 ───────────────────────────

test("createAuthGate: 세 가지 토큰 출처를 그대로 verify에 전달한다", () => {
    const cases = [
        ["POST", { authorization: "Bearer  spaced  " }, "spaced"],
        ["POST", { "x-tabybot-token": "alt" }, "alt"],
        ["GET", {}, "query"],
    ];
    for (const [method, headers, expected] of cases) {
        const { authorized, calls } = gateOf();
        assert.equal(authorized(urlOf("/api/state?token=query"), reqOf(method, headers)), false, `headers=${JSON.stringify(headers)}`);
        assert.deepEqual(calls, [expected], `headers=${JSON.stringify(headers)}`);
    }
});

test("createAuthGate: verify의 참/거짓에 따라 허용과 거부가 갈린다", () => {
    const { authorized, calls } = gateOf();
    const url = urlOf("/api/state");
    assert.equal(authorized(url, reqOf("POST", { authorization: "Bearer good" })), true);
    assert.equal(authorized(url, reqOf("POST", { authorization: "Bearer bad" })), false);
    assert.deepEqual(calls, ["good", "bad"]);
});

test("createAuthGate: GET이어도 /api/ 안이면 토큰을 검증한다", () => {
    const { authorized, calls } = gateOf();
    assert.equal(authorized(urlOf("/api/state"), reqOf("GET", { authorization: "Bearer good" })), true);
    assert.equal(authorized(urlOf("/api/state"), reqOf("GET", { authorization: "Bearer bad" })), false);
    assert.deepEqual(calls, ["good", "bad"]);
});

test("반례: verify의 반환값을 불리언으로 바꾸지 않고 그대로 돌려준다", () => {
    const marker = { allowed: true };
    const authorized = createAuthGate({ enabled: () => true, verify: () => marker });
    assert.equal(authorized(urlOf("/api/state"), reqOf("POST", { authorization: "Bearer t" })), marker);
});

test("createAuthGate: 토큰이 비어 있으면 verify를 부르지 않고 거부한다", () => {
    const emptySources = [{}, { authorization: "Bearer " }, { "x-tabybot-token": "" }, { authorization: "Basic abc" }];
    for (const headers of emptySources) {
        const { authorized, calls } = gateOf({ verify: () => true });
        assert.equal(authorized(urlOf("/api/state"), reqOf("POST", headers)), false, `headers=${JSON.stringify(headers)}`);
        assert.deepEqual(calls, [], `headers=${JSON.stringify(headers)}`);
    }
});

test("createAuthGate: verify가 함수가 아니면 기본값(항상 거부)이 쓰인다", () => {
    // verify: "yes"는 typeof "function"이 아니므로 무시된다.
    const authorized = createAuthGate({ enabled: () => true, verify: "yes" });
    assert.equal(authorized(urlOf("/api/state"), reqOf("POST", { authorization: "Bearer good" })), false);
});

test("createAuthGate: verify가 예외를 던지면 그대로 전파된다", () => {
    const boom = new Error("boom");
    const authorized = createAuthGate({
        enabled: () => true,
        verify: () => {
            throw boom;
        },
    });
    assert.throws(() => authorized(urlOf("/api/state"), reqOf("POST", { authorization: "Bearer t" })), boom);
});

test("불변 조건: 공개 경로 판정은 토큰 검증과 무관하게 항상 참이다", () => {
    const publicRequests = [
        ["/sw.js", "GET"],
        ["/sw.js", "POST"],
        ["/manifest.webmanifest", "DELETE"],
        ["/assets/icons/x.png", "PUT"],
    ];
    let verifies = 0;
    for (const verify of [
        () => true,
        () => false,
        () => {
            verifies += 1;
            return false;
        },
    ]) {
        for (const [path, method] of publicRequests) {
            const authorized = createAuthGate({ enabled: () => true, verify });
            assert.equal(authorized(urlOf(path), reqOf(method, {})), true, `${method} ${path}`);
        }
    }
    assert.equal(verifies, 0, "verify는 한 번도 불리면 안 된다");
});
