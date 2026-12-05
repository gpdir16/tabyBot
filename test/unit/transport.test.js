import assert from "node:assert/strict";
import test from "node:test";
import {
    isRetryableError,
    parseJwtClaims,
    requestWithRetry,
    sleep,
    stoppedError,
    streamWithFallback,
    throwIfAborted,
} from "../../codes/lib/llm/transport.js";
import { forAll, mulberry32, textGen } from "../helpers/property.js";

// ── 공용 도구 ────────────────────────────────────────────
// setTimeout까지 가짜로 바꿔서 재시도 지연을 실제로 기다리지 않고 검증한다.
// setImmediate는 가짜로 바꾸지 않으므로 마이크로태스크를 비우는 용도로 쓸 수 있다.
function useFakeTimers(t, now = 0) {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now });
}

function flush() {
    return new Promise((resolve) => setImmediate(resolve));
}

function retryableError(message = "boom") {
    return Object.assign(new Error(message), { status: 503 });
}

// await 대신 즉시 붙여 두어 미처리 거부(unhandled rejection) 경고가 뜨지 않게 한다.
function settle(promise) {
    return promise.then(
        (value) => ({ ok: true, value }),
        (error) => ({ ok: false, error }),
    );
}

// ── isRetryableError ────────────────────────────────────

test("isRetryableError: 일시적 전송 오류 문구를 모두 인식한다", () => {
    const messages = [
        "premature close",
        "socket hang up",
        "fetch failed",
        "network error",
        "connection reset",
        "connection terminated",
        "read ECONNRESET",
        "ETIMEDOUT",
        "EAI_AGAIN",
        "UND_ERR_SOCKET",
        "terminated",
    ];
    for (const message of messages) {
        assert.equal(isRetryableError({ message }), true, `재시도해야 함: ${message}`);
    }
});

test("characterization: 상태 코드 집합은 408, 425, 429, 500, 502, 503, 504뿐이다", () => {
    for (const status of [408, 425, 429, 500, 502, 503, 504]) {
        assert.equal(isRetryableError({ status }), true, `status=${status}`);
    }
    // 501, 505는 집합에 없고 400/404도 아니다. (텍스트에 5xx가 적혀 있을 때만 재시도한다)
    for (const status of [400, 401, 404, 409, 422, 501, 505]) {
        assert.equal(isRetryableError({ status }), false, `status=${status}는 재시도하면 안 됨`);
    }
});

test("isRetryableError: status, statusCode, response.status를 모두 읽는다", () => {
    assert.equal(isRetryableError({ status: 503 }), true);
    assert.equal(isRetryableError({ statusCode: 503 }), true);
    assert.equal(isRetryableError({ response: { status: 503 } }), true);
    // status가 있으면 statusCode보다 우선한다.
    assert.equal(isRetryableError({ status: 400, statusCode: 503 }), false);
    // 문자열 상태 코드도 숫자로 바꾼다.
    assert.equal(isRetryableError({ status: "429" }), true);
    assert.equal(isRetryableError({ status: "root" }), false);
});

test("characterization: 숫자나 문자열 상태 코드를 직접 넘기면 재시도 불가로 판정한다", () => {
    // err.status를 읽기 때문에 원시값 429는 상태 코드로 인식되지 않는다.
    assert.equal(isRetryableError(429), false);
    assert.equal(isRetryableError("503"), false);
    assert.equal(isRetryableError(0), false);
});

test("isRetryableError: 재시도 문구와 상태 표기를 인식한다", () => {
    const messages = [
        "Rate limit reached",
        "rate_limit_exceeded",
        "Too many requests",
        "server overloaded",
        "service temporarily unavailable",
        "please try again later",
        "HTTP 503",
        "status: 429",
        "error 500",
        "no status but 500",
    ];
    for (const message of messages) {
        assert.equal(isRetryableError({ message }), true, `재시도해야 함: ${message}`);
    }
});

test("isRetryableError: 재시도와 무관한 문구는 거부한다", () => {
    const cases = [
        { message: "invalid api key" },
        { message: "http 400" },
        { message: "error 404" },
        { message: "http 5030" }, // 숫자가 더 이어지면 5xx로 보지 않는다
        { message: "xhttp 503" }, // 단어 경계가 아니면 보지 않는다
        { message: "   " },
        {},
        null,
        undefined,
    ];
    for (const err of cases) {
        assert.equal(isRetryableError(err), false, `재시도하면 안 됨: ${JSON.stringify(err)}`);
    }
});

test("반례: 'unterminated'에 'terminated'가 포함되어 결정적 오류도 재시도한다", () => {
    // JSON 파싱 실패처럼 다시 시도해도 결과가 같은 오류인데 전송 오류로 오인한다.
    assert.equal(isRetryableError({ message: "Unterminated string in JSON at position 3" }), true);
});

test("불변 조건: 텍스트 기반 판정은 대소문자에 의존하지 않는다", () => {
    const rng = mulberry32(7);
    const markers = [
        "premature close",
        "socket hang up",
        "fetch failed",
        "rate limit",
        "too many requests",
        "overloaded",
        "temporarily unavailable",
        "try again",
        "http 503",
        "status 429",
        "error 500",
    ];
    for (const marker of markers) {
        const mixed = [...marker].map((ch) => (rng() < 0.5 ? ch.toUpperCase() : ch)).join("");
        assert.equal(isRetryableError({ message: mixed }), true, `대소문자 혼합: ${mixed}`);
    }
});

// ── stoppedError / throwIfAborted ───────────────────────

test("stoppedError: 이름은 AbortError이고 부분 텍스트는 선택이다", () => {
    const plain = stoppedError();
    assert.ok(plain instanceof Error);
    assert.equal(plain.name, "AbortError");
    assert.equal(plain.message, "Stopped by user.");
    assert.equal(Object.hasOwn(plain, "partialText"), false);

    // 빈 문자열도 "전달됨"으로 취급한다(undefined와 구분된다).
    const withEmpty = stoppedError("");
    assert.equal(Object.hasOwn(withEmpty, "partialText"), true);
    assert.equal(withEmpty.partialText, "");

    const withText = stoppedError("부분 응답");
    assert.equal(withText.partialText, "부분 응답");
    assert.equal(withText.name, "AbortError");
});

test("throwIfAborted: 중단된 signal에서만 던진다", () => {
    const controller = new AbortController();
    assert.doesNotThrow(() => throwIfAborted(undefined));
    assert.doesNotThrow(() => throwIfAborted(null));
    assert.doesNotThrow(() => throwIfAborted(controller.signal));

    controller.abort();
    assert.throws(
        () => throwIfAborted(controller.signal),
        (err) => err.name === "AbortError" && err.message === "Stopped by user." && !("partialText" in err),
    );
});

// ── requestWithRetry ────────────────────────────────────

test("requestWithRetry: 첫 시도가 성공하면 한 번만 호출한다", async () => {
    let calls = 0;
    const value = await requestWithRetry(undefined, () => {
        calls += 1;
        return "결과";
    });
    assert.equal(value, "결과");
    assert.equal(calls, 1);
});

test("requestWithRetry: 재시도 가능한 오류 뒤에 성공하면 지연은 정확히 400ms다", async (t) => {
    useFakeTimers(t);
    const stamps = [];
    const controller = new AbortController(); // 중단되지 않는 signal 경로도 함께 지나간다
    const p = requestWithRetry(
        controller.signal,
        () => {
            stamps.push(Date.now());
            if (stamps.length === 1) throw retryableError();
            return "두번째";
        },
        { attempts: 2 },
    );
    await flush();
    assert.deepEqual(stamps, [0], "첫 시도는 지연 없이 t=0에서 시작한다");
    t.mock.timers.tick(400);
    await flush();
    assert.equal(await p, "두번째");
    assert.deepEqual(stamps, [0, 400]);
});

test("requestWithRetry: 시도를 모두 쓰면 마지막 오류를 그대로 던진다", async (t) => {
    useFakeTimers(t);
    const stamps = [];
    const errors = [];
    const p = settle(
        requestWithRetry(
            undefined,
            () => {
                stamps.push(Date.now());
                const err = retryableError(`시도${stamps.length}`);
                errors.push(err);
                throw err;
            },
            { attempts: 4 },
        ),
    );
    await flush();
    for (const ms of [400, 800, 1600]) {
        t.mock.timers.tick(ms);
        await flush();
    }
    const { ok, error } = await p;
    assert.equal(ok, false);
    assert.equal(error, errors.at(-1), "마지막 오류 인스턴스를 그대로 던져야 함");
    // 400 * 2**attempt: 400, 800, 1600
    assert.deepEqual(stamps, [0, 400, 1200, 2800]);
});

test("requestWithRetry: 지연은 4000ms에서 상한이 걸린다", async (t) => {
    useFakeTimers(t);
    const stamps = [];
    const p = settle(
        requestWithRetry(
            undefined,
            () => {
                stamps.push(Date.now());
                throw retryableError();
            },
            { attempts: 6 },
        ),
    );
    await flush();
    for (const ms of [400, 800, 1600, 3200, 4000]) {
        t.mock.timers.tick(ms);
        await flush();
    }
    assert.equal((await p).ok, false);
    // 6번째 지연은 6400이 아니라 4000으로 잘린다.
    assert.deepEqual(stamps, [0, 400, 1200, 2800, 6000, 10000]);
});

test("requestWithRetry: 재시도 불가 오류는 즉시 던지고 지연하지 않는다", async (t) => {
    useFakeTimers(t);
    const err = Object.assign(new Error("invalid api key"), { status: 401 });
    let calls = 0;
    const p = settle(
        requestWithRetry(
            undefined,
            () => {
                calls += 1;
                throw err;
            },
            { attempts: 5 },
        ),
    );
    assert.deepEqual(await p, { ok: false, error: err });
    assert.equal(calls, 1);
    // 재시도 타이머가 걸렸다면 tick 뒤에 두 번째 호출이 생긴다.
    t.mock.timers.tick(10_000);
    await flush();
    assert.equal(calls, 1, "재시도 불가 오류는 타이머를 걸지 않는다");
});

test("requestWithRetry: attempts를 정규화한다(최소 1회)", async (t) => {
    useFakeTimers(t);
    for (const attempts of [1, 0, -5, Number.NaN, "abc", null, "1"]) {
        let calls = 0;
        const err = retryableError();
        const { ok, error } = await settle(
            requestWithRetry(
                undefined,
                () => {
                    calls += 1;
                    throw err;
                },
                { attempts },
            ),
        );
        assert.equal(ok, false, `attempts=${attempts}`);
        assert.equal(error, err, `attempts=${attempts}`);
        assert.equal(calls, 1, `attempts=${attempts}는 한 번만 호출해야 함`);
    }

    // attempts를 아예 넘기지 않으면 기본값 2회다.
    let defaultCalls = 0;
    const defaulted = settle(
        requestWithRetry(undefined, () => {
            defaultCalls += 1;
            throw retryableError();
        }),
    );
    await flush();
    assert.equal(defaultCalls, 1);
    t.mock.timers.tick(400);
    await flush();
    assert.equal((await defaulted).ok, false);
    assert.equal(defaultCalls, 2, "기본값은 2회 시도");

    // 문자열 숫자는 횟수로 인정한다
    let calls = 0;
    const p = settle(
        requestWithRetry(
            undefined,
            () => {
                calls += 1;
                throw retryableError();
            },
            { attempts: "3" },
        ),
    );
    await flush();
    assert.equal(calls, 1);
    t.mock.timers.tick(400);
    await flush();
    assert.equal(calls, 2, 'attempts="3"이면 두 번째 시도가 있어야 함');
    t.mock.timers.tick(800);
    await flush();
    assert.equal(calls, 3);
    assert.equal((await p).ok, false);
});

test("requestWithRetry: 이미 중단된 signal이면 요청 결과를 Abort로 바꾼다", async () => {
    const controller = new AbortController();
    controller.abort();
    let calls = 0;
    const { ok, error } = await settle(
        requestWithRetry(controller.signal, () => {
            calls += 1;
            throw new Error("boom");
        }),
    );
    assert.equal(calls, 1);
    assert.equal(ok, false);
    assert.equal(error.name, "AbortError");
    // 원래 오류가 아니라 stoppedError로 정규화된다
    assert.equal(error.message, "Stopped by user.");
    assert.equal("partialText" in error, false);
});

test("requestWithRetry: 요청이 AbortError를 던져도 stoppedError로 바꾼다", async () => {
    const abort = Object.assign(new Error("aborted by sdk"), { code: "ABORT_ERR" });
    const { error } = await settle(
        requestWithRetry(undefined, () => {
            throw abort;
        }),
    );
    assert.notEqual(error, abort);
    assert.equal(error.name, "AbortError");
});

test("requestWithRetry: 지연 중에 중단하면 AbortError로 거부하고 다시 시도하지 않는다", async (t) => {
    useFakeTimers(t);
    const controller = new AbortController();
    let calls = 0;
    const p = settle(
        requestWithRetry(
            controller.signal,
            () => {
                calls += 1;
                throw retryableError();
            },
            { attempts: 4 },
        ),
    );
    await flush();
    assert.equal(calls, 1);
    controller.abort();
    const { ok, error } = await p;
    assert.equal(ok, false);
    assert.equal(error.name, "AbortError");
    // 타이머가 살아 있으면 tick 뒤에 두 번째 시도가 일어난다.
    t.mock.timers.tick(10_000);
    await flush();
    assert.equal(calls, 1, "중단 후에는 추가 시도가 없어야 함");
});

test("characterization: 중단된 signal이어도 요청이 성공하면 결과를 돌려준다", async () => {
    const controller = new AbortController();
    controller.abort();
    assert.equal(await requestWithRetry(controller.signal, () => "성공"), "성공");
});

// ── streamWithFallback ──────────────────────────────────

test("streamWithFallback: 스트림이 성공하면 폴백을 쓰지 않고 빈 partial을 넘긴다", async () => {
    const seen = [];
    const result = await streamWithFallback({
        signal: undefined,
        runStream: (partial) => {
            seen.push(partial);
            return "스트림";
        },
        runFallback: () => "폴백",
    });
    assert.equal(result, "스트림");
    assert.deepEqual(seen, [{ text: "" }]);
});

test("streamWithFallback: 기본 attempts=2는 스트림 1회 뒤 폴백으로 간다", async () => {
    const streamErr = retryableError("stream");
    let streamCalls = 0;
    let fallbackCalls = 0;
    const result = await streamWithFallback({
        signal: undefined,
        runStream: () => {
            streamCalls += 1;
            throw streamErr;
        },
        runFallback: () => {
            fallbackCalls += 1;
            return "폴백";
        },
    });
    assert.equal(result, "폴백");
    assert.equal(streamCalls, 1);
    assert.equal(fallbackCalls, 1);
});

test("streamWithFallback: attempts=3이면 스트림 2회(지연 400ms) 뒤 폴백", async (t) => {
    useFakeTimers(t);
    const stamps = [];
    const p = streamWithFallback({
        signal: undefined,
        attempts: 3,
        runStream: () => {
            stamps.push(Date.now());
            throw retryableError();
        },
        runFallback: () => {
            stamps.push(Date.now());
            return "폴백";
        },
    });
    await flush();
    assert.deepEqual(stamps, [0]);
    t.mock.timers.tick(400);
    await flush();
    assert.equal(await p, "폴백");
    assert.deepEqual(stamps, [0, 400, 400]);
});

test("streamWithFallback: attempts=4는 스트림 3회(400ms, 800ms) 뒤 폴백", async (t) => {
    useFakeTimers(t);
    const stamps = [];
    const p = streamWithFallback({
        signal: undefined,
        attempts: 4,
        runStream: () => {
            stamps.push(Date.now());
            throw retryableError();
        },
        runFallback: () => "폴백",
    });
    await flush();
    for (const ms of [400, 800]) {
        t.mock.timers.tick(ms);
        await flush();
    }
    assert.equal(await p, "폴백");
    assert.deepEqual(stamps, [0, 400, 1200], "스트림 시도 시작 시각");
});

test("streamWithFallback: 재시도된 시도는 부분 텍스트를 물려받지 않는다", async (t) => {
    useFakeTimers(t);
    const partials = [];
    const p = streamWithFallback({
        signal: undefined,
        attempts: 3,
        runStream: (partial) => {
            partials.push(partial);
            if (partials.length === 1) {
                partial.text = "첫 시도 조각";
                throw retryableError();
            }
            return "두번째";
        },
        runFallback: () => "폴백",
    });
    await flush();
    t.mock.timers.tick(400);
    assert.equal(await p, "두번째");
    assert.equal(partials.length, 2);
    assert.notEqual(partials[0], partials[1]);
    assert.deepEqual(partials[1], { text: "" }, "두번째 시도는 빈 partial로 시작해야 함");
});

test("streamWithFallback: attempts=1이면 폴백 없이 스트림 오류를 던진다", async () => {
    const streamErr = retryableError("한번만");
    let fallbackCalls = 0;
    const { ok, error } = await settle(
        streamWithFallback({
            signal: undefined,
            attempts: 1,
            runStream: () => {
                throw streamErr;
            },
            runFallback: () => {
                fallbackCalls += 1;
                return "폴백";
            },
        }),
    );
    assert.equal(ok, false);
    assert.equal(error, streamErr);
    assert.equal(fallbackCalls, 0);
});

test("streamWithFallback: attempts=0이면 스트림 1회 뒤 폴백 없이 오류를 던진다", async () => {
    const streamErr = retryableError("attempts0");
    let fallbackCalls = 0;
    let streamCalls = 0;
    const { ok, error } = await settle(
        streamWithFallback({
            signal: undefined,
            attempts: 0,
            runStream: () => {
                streamCalls += 1;
                throw streamErr;
            },
            runFallback: () => {
                fallbackCalls += 1;
                return "폴백";
            },
        }),
    );
    assert.equal(ok, false);
    assert.equal(error, streamErr);
    assert.equal(streamCalls, 1, "attempts=0은 1회로 올림된다");
    assert.equal(fallbackCalls, 0);
});

test("streamWithFallback: 재시도 불가 오류는 폴백 없이 즉시 던진다", async () => {
    const streamErr = Object.assign(new Error("bad request"), { status: 400 });
    let fallbackCalls = 0;
    const { error } = await settle(
        streamWithFallback({
            signal: undefined,
            runStream: () => {
                throw streamErr;
            },
            runFallback: () => {
                fallbackCalls += 1;
                return "폴백";
            },
        }),
    );
    assert.equal(error, streamErr);
    assert.equal(fallbackCalls, 0);
});

test("streamWithFallback: 중단되면 그때까지의 부분 텍스트를 담아 AbortError를 던진다", async () => {
    const partials = [];
    const { ok, error } = await settle(
        streamWithFallback({
            signal: undefined,
            attempts: 3,
            runStream: (partial) => {
                partials.push(partial);
                partial.text = "모은 조각";
                throw stoppedError();
            },
            runFallback: () => "폴백",
        }),
    );
    assert.equal(ok, false);
    assert.equal(error.name, "AbortError");
    assert.equal(error.partialText, "모은 조각");
    assert.equal(partials.length, 1, "중단은 재시도하지 않는다");
});

test("streamWithFallback: 이미 중단된 signal이면 runStream 오류를 AbortError로 바꾼다", async () => {
    const controller = new AbortController();
    controller.abort();
    let partial;
    const { error } = await settle(
        streamWithFallback({
            signal: controller.signal,
            runStream: (p) => {
                partial = p;
                throw new Error("late failure");
            },
            runFallback: () => "폴백",
        }),
    );
    assert.deepEqual(partial, { text: "" }, "시도마다 모듈이 빈 partial을 새로 만든다");
    assert.equal(error.name, "AbortError");
    assert.equal(error.partialText, "", "첫 시도의 빈 partial이 그대로 실린다");
});

test("streamWithFallback: 스트림과 폴백이 모두 실패하면 스트림 오류를 던진다", async () => {
    const streamErr = retryableError("stream-err");
    const fallbackErr = new Error("fallback-err");
    const { error } = await settle(
        streamWithFallback({
            signal: undefined,
            runStream: () => {
                throw streamErr;
            },
            runFallback: () => {
                throw fallbackErr;
            },
        }),
    );
    assert.equal(error, streamErr, "폴백 오류는 버려지고 스트림 오류가 남는다");
});

test("streamWithFallback: 폴백이 중단되면 부분 텍스트 없이 AbortError를 던진다", async () => {
    const { error } = await settle(
        streamWithFallback({
            signal: undefined,
            runStream: () => {
                throw retryableError();
            },
            runFallback: () => {
                throw Object.assign(new Error("stop"), { code: "ABORT_ERR" });
            },
        }),
    );
    assert.equal(error.name, "AbortError");
    assert.equal("partialText" in error, false);
});

// ── parseJwtClaims ──────────────────────────────────────

test("parseJwtClaims: 서명 부분을 검증하지 않고 클레임만 푼다", () => {
    // {"sub":"1234567890","name":"김철수","iat":1516239022}
    const payload = Buffer.from('{"sub":"1234567890","name":"김철수","iat":1516239022}').toString("base64url");
    const token = `eyJhbGciOiJIUzI1NiJ9.${payload}.서명은-확인하지-않는다`;
    assert.deepEqual(parseJwtClaims(token), { sub: "1234567890", name: "김철수", iat: 1516239022 });
});

test("parseJwtClaims: 문자열이 아니거나 마디가 3개가 아니면 null", () => {
    for (const token of [null, undefined, 123, {}, [], "", "abc", "a.b", "a.b.c.d", "..", "a.."]) {
        assert.equal(parseJwtClaims(token), null, `통과하면 안 됨: ${JSON.stringify(token)}`);
    }
});

test("parseJwtClaims: base64url이 아니거나 JSON이 아니면 null", () => {
    for (const token of ["a.!!!.c", "a.bm90IGpzb24.c", "a..c", "a._w.c"]) {
        assert.equal(parseJwtClaims(token), null, `통과하면 안 됨: ${token}`);
    }
});

test("characterization: base64url의 -와 _를 표준 알파벳으로 되돌려 읽는다", () => {
    // UTF-8 바이트 때문에 표준 base64로는 -/_ 자리가 생기는 페이로드다.
    const claims = parseJwtClaims("h.eyJ0ZXh0Ijoi6rCA6rCA6rCA6rCA6rCA6rCA6rC-378ifQ.s");
    assert.deepEqual(claims, { text: "가가가가가가갾߿" });
});

test("불변 조건: 어떤 텍스트든 base64url 왕복이 보존된다", () => {
    forAll(
        textGen({ maxLen: 32 }),
        (text) => {
            const payload = Buffer.from(JSON.stringify({ text })).toString("base64url");
            return JSON.stringify(parseJwtClaims(`h.${payload}.s`)) === JSON.stringify({ text });
        },
        { runs: 120, seed: 11, label: "parseJwtClaims 왕복" },
    );
});

// ── sleep ───────────────────────────────────────────────

test("sleep: 지정한 시간만큼만 기다린다", async (t) => {
    useFakeTimers(t);
    let done = false;
    const p = sleep(250).then(() => {
        done = true;
    });
    await flush();
    t.mock.timers.tick(249);
    await flush();
    assert.equal(done, false, "249ms에서는 아직 끝나면 안 된다");
    t.mock.timers.tick(1);
    await p; // 정확히 250ms에서 끝나야 한다(더 길면 여기서 멈춘다)
});

test("sleep: 0ms와 signal 없음도 처리한다", async (t) => {
    useFakeTimers(t);
    let done = false;
    const p = sleep(0, undefined).then(() => {
        done = true;
    });
    await flush();
    assert.equal(done, false, "타이머가 울리기 전에는 끝나지 않는다");
    t.mock.timers.tick(0);
    await p; // 0ms 타이머가 울려야 끝난다
});

test("sleep: 중단되면 로그인 취소 오류로 바꾼다", async (t) => {
    useFakeTimers(t);
    const controller = new AbortController();
    const p = settle(sleep(10_000, controller.signal));
    await flush();
    controller.abort();
    const { ok, error } = await p;
    assert.equal(ok, false);
    assert.equal(error.name, "Error", "AbortError가 아니라 일반 Error로 바꾼다");
    assert.equal(error.message, "Login cancelled.");
});

test("sleep: 이미 중단된 signal이면 대기 없이 즉시 취소된다", async () => {
    const controller = new AbortController();
    controller.abort();
    const { error } = await settle(sleep(500, controller.signal));
    assert.equal(error.message, "Login cancelled.");
});
