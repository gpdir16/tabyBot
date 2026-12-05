import assert from "node:assert/strict";
import test from "node:test";
import {
    computeNextRun,
    defaultTimeZone,
    describeSchedule,
    isValidTimeZone,
    parseAt,
    parseCron,
    parseEvery,
    sameWallClock,
} from "../../codes/lib/scheduling/time.js";
import { forAll, textGen } from "../helpers/property.js";

const TZ = "Asia/Seoul";

function zonedParts(date, timeZone) {
    const dtf = new Intl.DateTimeFormat("en-US", {
        timeZone,
        weekday: "short",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
    });
    const map = {};
    for (const part of dtf.formatToParts(date)) if (part.type !== "literal") map[part.type] = part.value;
    const DOW = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
    return {
        year: Number(map.year),
        month: Number(map.month),
        day: Number(map.day),
        hour: Number(map.hour) % 24,
        minute: Number(map.minute),
        dow: DOW[map.weekday],
    };
}

test("isValidTimeZone", () => {
    assert.equal(isValidTimeZone("Asia/Seoul"), true);
    assert.equal(isValidTimeZone("UTC"), true);
    assert.equal(isValidTimeZone("America/New_York"), true);
    assert.equal(isValidTimeZone("Mars/Phobos"), false);
    assert.equal(isValidTimeZone(""), false);
    assert.equal(isValidTimeZone("   "), false);
});

test("defaultTimeZone: 비어 있지 않은 문자열", () => {
    const tz = defaultTimeZone();
    assert.equal(typeof tz, "string");
    assert.ok(tz.length > 0);
});

// ── parseEvery ────────────────────────────────────────────

test("parseEvery: 단위와 라벨 정규화", () => {
    assert.deepEqual(parseEvery("5m"), { ms: 300_000, label: "5m" });
    assert.deepEqual(parseEvery("2h"), { ms: 7_200_000, label: "2h" });
    assert.deepEqual(parseEvery("1d"), { ms: 86_400_000, label: "1d" });
    assert.deepEqual(parseEvery("60s"), { ms: 60_000, label: "60s" });
    assert.deepEqual(parseEvery("@every 10 minutes"), { ms: 600_000, label: "10m" });
    assert.deepEqual(parseEvery("  3 hours "), { ms: 10_800_000, label: "3h" });
});

test("parseEvery: 최소 60초, 최대 100년 미만", () => {
    assert.ok(parseEvery("59s").error);
    assert.ok(parseEvery("0m").error);
    assert.ok(parseEvery("36526d").error);
    assert.ok(parseEvery("36525d").ms);
});

test("parseEvery: 형식 오류", () => {
    for (const bad of ["", "5", "abc", "5x", "-5m", "5 m 5", "@every", "1.5m"]) {
        assert.ok(parseEvery(bad).error, `통과하면 안 됨: ${bad}`);
    }
});

test("불변 조건: parseEvery 라벨은 왕복한다", () => {
    const units = ["s", "m", "h", "d"];
    for (const unit of units) {
        for (const n of [1, 2, 59, 60, 1000]) {
            const once = parseEvery(`${n}${unit}`);
            if (once.error) continue;
            const twice = parseEvery(once.label);
            assert.equal(twice.error, undefined);
            assert.equal(twice.ms, once.ms);
            assert.equal(twice.label, once.label);
        }
    }
});

// ── parseCron ─────────────────────────────────────────────

test("parseCron: 기본 필드", () => {
    const parsed = parseCron("30 9 * * *");
    assert.deepEqual([...parsed.minute], [30]);
    assert.deepEqual([...parsed.hour], [9]);
    assert.equal(parsed.domStar, true);
    assert.equal(parsed.dowStar, true);
});

test("parseCron: 별칭과 범위, 스텝", () => {
    const parsed = parseCron("0 9 * jan-mar mon-fri");
    assert.deepEqual(
        [...parsed.month].sort((a, b) => a - b),
        [1, 2, 3],
    );
    assert.deepEqual(
        [...parsed.dow].sort((a, b) => a - b),
        [1, 2, 3, 4, 5],
    );

    const step = parseCron("*/15 * * * *");
    assert.deepEqual(
        [...step.minute].sort((a, b) => a - b),
        [0, 15, 30, 45],
    );
});

test("parseCron: 요일 7은 0으로 접힌다", () => {
    assert.deepEqual([...parseCron("0 0 * * 7").dow], [0]);
    assert.deepEqual([...parseCron("0 0 * * 0,7").dow], [0]);
});

test("parseCron: 잘못된 표현은 null", () => {
    for (const bad of [
        "",
        "* * * *",
        "* * * * * *",
        "60 * * * *",
        "* 24 * * *",
        "* * 0 * *",
        "* * 32 * *",
        "* * * 13 *",
        "* * * * 8",
        "a * * * *",
        "5-1 * * * *",
    ]) {
        assert.equal(parseCron(bad), null, `통과하면 안 됨: ${bad}`);
    }
});

// ── parseAt ───────────────────────────────────────────────

test("parseAt: 타임존 없는 표기는 지정 타임존의 벽시계로 해석한다", () => {
    const { date } = parseAt("2026-09-11T08:00", TZ);
    const parts = zonedParts(date, TZ);
    assert.equal(parts.year, 2026);
    assert.equal(parts.month, 9);
    assert.equal(parts.day, 11);
    assert.equal(parts.hour, 8);
    assert.equal(parts.minute, 0);
});

test("parseAt: 타임존 오프셋 표기는 그대로 해석한다", () => {
    const { date } = parseAt("2026-09-11T08:00:00Z", TZ);
    assert.equal(date.toISOString(), "2026-09-11T08:00:00.000Z");

    const plus = parseAt("2026-09-11T08:00:00+09:00", TZ);
    assert.equal(plus.date.toISOString(), "2026-09-10T23:00:00.000Z");
});

test("parseAt: 잘못된 입력", () => {
    for (const bad of ["", "2026-13-01T00:00", "2026-01-32T00:00", "2026-01-01T24:00", "2026-01-01T00:60", "내일 아침"]) {
        assert.ok(parseAt(bad, TZ).error, `통과하면 안 됨: ${bad}`);
    }
});

test("불변 조건: parseAt 결과는 요청한 벽시계와 일치한다", () => {
    for (const tz of ["UTC", "Asia/Seoul", "America/New_York", "Europe/London", "Australia/Lord_Howe"]) {
        for (const text of ["2026-03-15T02:30", "2026-11-01T01:30", "2026-06-01T12:00"]) {
            const result = parseAt(text, tz);
            if (result.error) continue;
            const expected = text.slice(0, 16).replace("T", " ");
            const parts = zonedParts(result.date, tz);
            const actual = `${parts.year}-${String(parts.month).padStart(2, "0")}-${String(parts.day).padStart(2, "0")} ${String(parts.hour).padStart(2, "0")}:${String(parts.minute).padStart(2, "0")}`;
            // 존재하지 않는 현지 시각(DST 건너뛰기)은 다음 유효 시각으로 밀리므로 분 단위까지 같게 나온다.
            assert.equal(actual, expected, `${tz} ${text}`);
        }
    }
});

// ── computeNextRun ────────────────────────────────────────

test("computeNextRun: every는 정확히 from + 간격", () => {
    const from = new Date("2026-01-01T00:00:00Z");
    const next = computeNextRun({ kind: "every", every: "5m", timezone: "UTC" }, from);
    assert.equal(next.toISOString(), "2026-01-01T00:05:00.000Z");
});

test("computeNextRun: every 형식 오류면 null", () => {
    assert.equal(computeNextRun({ kind: "every", every: "nope", timezone: "UTC" }), null);
});

test("computeNextRun: at은 미래일 때만 값이 있다", () => {
    const from = new Date("2026-01-01T00:00:00Z");
    assert.equal(computeNextRun({ kind: "at", at: "2026-01-02T00:00:00Z", timezone: "UTC" }, from).toISOString(), "2026-01-02T00:00:00.000Z");
    assert.equal(computeNextRun({ kind: "at", at: "2025-12-31T00:00:00Z", timezone: "UTC" }, from), null);
});

test("computeNextRun: cron은 지정한 분과 시에 맞는다", () => {
    const from = new Date("2026-01-01T00:00:00Z");
    const next = computeNextRun({ kind: "cron", cron: "30 9 * * *", timezone: TZ }, from);
    const parts = zonedParts(next, TZ);
    assert.equal(parts.hour, 9);
    assert.equal(parts.minute, 30);
});

test("computeNextRun: 없는 날짜(2월 31일)는 null", () => {
    assert.equal(computeNextRun({ kind: "cron", cron: "0 0 31 2 *", timezone: "UTC" }, new Date("2026-01-01T00:00:00Z")), null);
});

test("computeNextRun: 알 수 없는 kind는 null", () => {
    assert.equal(computeNextRun({ kind: "nope" }), null);
    assert.equal(computeNextRun({}), null);
});

// 불변 조건: 결과는 언제나 from보다 미래다.
test("불변 조건: computeNextRun 결과는 항상 from보다 미래", () => {
    const jobs = [
        { kind: "every", every: "1m", timezone: "UTC" },
        { kind: "every", every: "1d", timezone: "UTC" },
        { kind: "cron", cron: "* * * * *", timezone: "UTC" },
        { kind: "cron", cron: "0 0 1 1 *", timezone: "UTC" },
        { kind: "cron", cron: "0 0 * * 0", timezone: "Asia/Seoul" },
        { kind: "at", at: "2030-01-01T00:00:00Z", timezone: "UTC" },
    ];
    for (const job of jobs) {
        for (let i = 0; i < 40; i++) {
            const from = new Date(Date.UTC(2026, 0, 1) + i * 86_400_000 * 3);
            const next = computeNextRun(job, from);
            if (next === null) continue;
            assert.ok(next instanceof Date);
            assert.ok(next.getTime() > from.getTime(), `${JSON.stringify(job)} from=${from.toISOString()} next=${next.toISOString()}`);
        }
    }
});

// 불변 조건: 크론 결과는 크론 식의 모든 필드를 만족한다.
test("불변 조건: 크론 다음 실행 시각은 식을 만족한다", () => {
    const expressions = ["*/15 * * * *", "30 9 * * *", "0 0 * * mon", "0 12 1 * *", "0 0 1 1 *", "5,35 8-10 * * tue,thu"];
    const from = new Date("2026-01-01T00:00:00Z");
    for (const expr of expressions) {
        const parsed = parseCron(expr);
        const next = computeNextRun({ kind: "cron", cron: expr, timezone: "UTC" }, from);
        assert.ok(next, `결과 없음: ${expr}`);
        const p = zonedParts(next, "UTC");
        assert.ok(parsed.minute.has(p.minute), `${expr} 분 불일치`);
        assert.ok(parsed.hour.has(p.hour), `${expr} 시 불일치`);
        assert.ok(parsed.month.has(p.month), `${expr} 월 불일치`);
        const domHit = parsed.dom.has(p.day);
        const dowHit = parsed.dow.has(p.dow);
        const expectedDay = parsed.domStar && parsed.dowStar ? true : parsed.domStar ? dowHit : parsed.dowStar ? domHit : domHit || dowHit;
        assert.equal(expectedDay, true, `${expr} 일/요일 불일치 (day=${p.day} dow=${p.dow})`);
    }
});

// 불변 조건: 같은 크론을 연속 계산하면 시각이 단조 증가한다.
test("불변 조건: 크론 연속 계산은 단조 증가", () => {
    let cursor = new Date("2026-01-01T00:00:00Z");
    let previous = cursor.getTime();
    for (let i = 0; i < 20; i++) {
        const next = computeNextRun({ kind: "cron", cron: "*/7 * * * *", timezone: "UTC" }, cursor);
        assert.ok(next.getTime() > previous);
        previous = next.getTime();
        cursor = next;
    }
});

test("sameWallClock: 같은 현지 분이면 tz와 무관하게 참", () => {
    const a = new Date("2026-01-01T00:00:00Z");
    const b = new Date("2026-01-01T00:00:30Z");
    assert.equal(sameWallClock(a, b, "UTC"), true);
    const c = new Date("2026-01-01T00:01:00Z");
    assert.equal(sameWallClock(a, c, "UTC"), false);
    assert.equal(sameWallClock("garbage", b, "UTC"), false);
});

test("describeSchedule: 사람이 읽는 형태", () => {
    assert.equal(describeSchedule({ kind: "every", every: "5m", timezone: "UTC" }), "every 5m (UTC)");
    assert.equal(describeSchedule({ kind: "at", at: "2026-01-01T00:00", timezone: "UTC" }), "at 2026-01-01T00:00 (UTC)");
    assert.equal(describeSchedule({ kind: "cron", cron: "0 9 * * *", timezone: "UTC" }), "cron 0 9 * * * (UTC)");
    assert.equal(describeSchedule({ kind: "nope", timezone: "UTC" }), "unknown");
});

test("불변 조건: 임의 문자열을 parseCron/parseEvery에 넣어도 던지지 않는다", () => {
    forAll(textGen({ maxLen: 30, alphabet: ["*", "0", "1", "5", "9", "-", ",", "/", " ", "m", "h", "j", "x"] }), (text) => {
        parseCron(text);
        parseEvery(text);
        parseAt(text, "UTC");
        return true;
    });
});

// ── 별칭 전수 확인 (변이 테스트가 찾은 구멍) ──────────────
// parseCronField는 범위의 양 끝점만 별칭으로 해석한다. 그래서 중간 이름(feb, apr 등)은
// 단독으로 쓰일 때만 해석된다. 모든 별칭을 단독으로 확인한다.
test("characterization: 12개 월 별칭이 모두 정확한 번호로 해석된다", () => {
    const months = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
    for (const [index, alias] of months.entries()) {
        const parsed = parseCron(`0 0 1 ${alias} *`);
        assert.deepEqual([...parsed.month], [index + 1], `${alias} -> ${index + 1}`);
    }
});

test("characterization: 7개 요일 별칭이 모두 정확한 번호로 해석된다", () => {
    const days = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
    for (const [index, alias] of days.entries()) {
        const parsed = parseCron(`0 0 * * ${alias}`);
        assert.deepEqual([...parsed.dow], [index], `${alias} -> ${index}`);
    }
});

test("characterization: 월 범위의 양 끝점이 모두 해석된다", () => {
    const pairs = [
        ["jan", "feb", 1, 2],
        ["mar", "apr", 3, 4],
        ["may", "jun", 5, 6],
        ["jul", "aug", 7, 8],
        ["sep", "oct", 9, 10],
        ["nov", "dec", 11, 12],
    ];
    for (const [from, to, start, end] of pairs) {
        const parsed = parseCron(`0 0 1 ${from}-${to} *`);
        assert.deepEqual(
            [...parsed.month].sort((a, b) => a - b),
            [start, end],
            `${from}-${to}`,
        );
    }
});

test("characterization: 요일 범위의 양 끝점이 모두 해석된다", () => {
    const pairs = [
        ["sun", "mon", 0, 1],
        ["tue", "wed", 2, 3],
        ["thu", "fri", 4, 5],
    ];
    for (const [from, to, start, end] of pairs) {
        const parsed = parseCron(`0 0 * * ${from}-${to}`);
        assert.deepEqual(
            [...parsed.dow].sort((a, b) => a - b),
            [start, end],
            `${from}-${to}`,
        );
    }
});

test("characterization: 대문자 별칭도 받는다", () => {
    assert.deepEqual([...parseCron("0 0 1 JAN *").month], [1]);
    assert.deepEqual([...parseCron("0 0 * * MON").dow], [1]);
});

test("characterization: 스텝 표기 뒤에 빈 구간이 오면 단일 값으로 본다", () => {
    // "5/" 는 끝 구간이 비어 있으므로 5 한 값만 뜻한다(5~59가 아니다).
    assert.deepEqual([...parseCron("5/ * * * *").minute], [5]);
    assert.deepEqual(
        [...parseCron("5/2 * * * *").minute].sort((a, b) => a - b),
        Array.from({ length: 28 }, (_, i) => 5 + i * 2),
    );
});
