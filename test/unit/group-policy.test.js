import assert from "node:assert/strict";
import test from "node:test";
import {
    CATCH_UP_MAX_CHARS,
    CATCH_UP_MAX_LINE_CHARS,
    catchUpText,
    calledBy,
    FIRST_CATCH_UP_TURNS,
    firstRound,
    formatLines,
    MAX_MESSAGES,
    MAX_ROUNDS,
    mustReply,
    newDiscussion,
    nextRound,
    parseMentions,
    pendingCalls,
    quoteBody,
    recordTurn,
    rotate,
} from "../../codes/lib/web/group-policy.js";

const MEMBERS = [
    { uuid: "u1", name: "알파" },
    { uuid: "u2", name: "베타" },
    { uuid: "u3", name: "gamma" },
];

test("parseMentions: 이름으로 찾고 순서를 지킨다", () => {
    const result = parseMentions("@베타 다음에 @알파", MEMBERS);
    assert.deepEqual(result.uuids, ["u2", "u1"]);
    assert.equal(result.everyone, false);
});

test("parseMentions: @가 없으면 즉시 빈 결과", () => {
    assert.deepEqual(parseMentions("그냥 대화", MEMBERS), { uuids: [], everyone: false });
    assert.deepEqual(parseMentions("", MEMBERS), { uuids: [], everyone: false });
    assert.deepEqual(parseMentions(null, MEMBERS), { uuids: [], everyone: false });
});

test("parseMentions: @all과 @everyone", () => {
    assert.equal(parseMentions("@all 확인", MEMBERS).everyone, true);
    assert.equal(parseMentions("@everyone 확인", MEMBERS).everyone, true);
    assert.equal(parseMentions("@alliance", MEMBERS).everyone, false);
});

test("parseMentions: 단어 경계를 지킨다", () => {
    assert.deepEqual(parseMentions("@gamma", MEMBERS).uuids, ["u3"]);
    assert.deepEqual(parseMentions("@gammax", MEMBERS).uuids, []);
    assert.deepEqual(parseMentions("x@gamme", MEMBERS).uuids, []);
    assert.deepEqual(parseMentions("@gamma_x", MEMBERS).uuids, []);
});

test("parseMentions: 코드 블록과 인용문 안은 무시한다", () => {
    assert.deepEqual(parseMentions("```\n@알파\n```", MEMBERS).uuids, []);
    assert.deepEqual(parseMentions("`@알파`", MEMBERS).uuids, []);
    assert.deepEqual(parseMentions("> @알파", MEMBERS).uuids, []);
    assert.deepEqual(parseMentions('"@알파"', MEMBERS).uuids, []);
});

test("parseMentions: 대소문자를 구분하지 않는다", () => {
    assert.deepEqual(parseMentions("@GAMMA", MEMBERS).uuids, ["u3"]);
});

test("parseMentions: 긴 이름이 먼저 매칭된다", () => {
    const members = [
        { uuid: "short", name: "김" },
        { uuid: "long", name: "김철수" },
    ];
    assert.deepEqual(parseMentions("@김철수", members).uuids, ["long"]);
});

test("parseMentions: 같은 이름을 두 번 불러도 한 번만", () => {
    assert.deepEqual(parseMentions("@알파 @알파", MEMBERS).uuids, ["u1"]);
});

test("불변 조건: 결과 uuid는 항상 멤버 부분집합이고 중복이 없다", () => {
    const uuids = new Set(MEMBERS.map((m) => m.uuid));
    for (const text of ["@알파 @베타 @gamma", "@모두 @all", "@알파@베타", "@알파 @알파 @알파"]) {
        const result = parseMentions(text, MEMBERS);
        assert.equal(new Set(result.uuids).size, result.uuids.length);
        for (const uuid of result.uuids) assert.ok(uuids.has(uuid));
    }
});

test("rotate: 순환이고 원소를 보존한다", () => {
    assert.deepEqual(rotate([1, 2, 3], 0), [1, 2, 3]);
    assert.deepEqual(rotate([1, 2, 3], 1), [2, 3, 1]);
    assert.deepEqual(rotate([1, 2, 3], 4), [2, 3, 1]);
    assert.deepEqual(rotate([], 5), []);
});

test("firstRound: 지목이 없으면 전원이 응답 후보", () => {
    const result = firstRound("아무 말", MEMBERS);
    assert.deepEqual(result.responders, ["u1", "u2", "u3"]);
    assert.deepEqual(result.addressed, []);
});

test("firstRound: all이면 전원이 지목된다", () => {
    const result = firstRound("@all 회의 시작", MEMBERS);
    assert.deepEqual(result.responders, ["u1", "u2", "u3"]);
    assert.deepEqual(result.addressed, ["u1", "u2", "u3"]);
});

test("firstRound: 특정 지목이면 그 사람만", () => {
    const result = firstRound("@베타 이것 봐", MEMBERS);
    assert.deepEqual(result.responders, ["u2"]);
    assert.deepEqual(result.addressed, ["u2"]);
});

test("토론 흐름: 호출이 없으면 1라운드에서 종료", () => {
    const d = newDiscussion(firstRound("안녕", MEMBERS));
    assert.equal(d.round, 0);
    recordTurn(d, "u1", { visible: true, text: "답변", members: MEMBERS });
    const result = nextRound(d);
    assert.equal(result.done, true);
    assert.equal(result.reason, "settled");
});

test("토론 흐름: 호출되면 다음 라운드가 열린다", () => {
    const d = newDiscussion(firstRound("@알파 시작", MEMBERS));
    recordTurn(d, "u1", { visible: true, text: "베타 확인 부탁해 @베타", members: MEMBERS });
    assert.deepEqual(pendingCalls(d), ["u2"]);
    const result = nextRound(d);
    assert.equal(result.done, false);
    assert.deepEqual(result.queue, ["u2"]);
    assert.equal(d.round, 1);
});

test("토론 흐름: 보이지 않는 턴은 집계하지 않는다", () => {
    const d = newDiscussion(firstRound("@알파 시작", MEMBERS));
    recordTurn(d, "u1", { visible: false, text: "@베타", members: MEMBERS });
    assert.equal(d.messages, 0);
    assert.deepEqual(d.calls, []);
});

test("토론 흐름: 자기 자신 호출은 무시", () => {
    const d = newDiscussion(firstRound("@알파 시작", MEMBERS));
    recordTurn(d, "u1", { visible: true, text: "@알파 나", members: MEMBERS });
    assert.deepEqual(pendingCalls(d), []);
});

test("토론 흐름: 최대 라운드에 닿으면 max_rounds로 끝난다", () => {
    const d = newDiscussion(firstRound("@알파 시작", MEMBERS));
    let guard = 0;
    while (guard++ < 10) {
        recordTurn(d, "u1", { visible: true, text: "@베타 계속", members: MEMBERS });
        const result = nextRound(d);
        if (result.done) {
            assert.ok(["max_rounds", "max_messages", "settled"].includes(result.reason));
            return;
        }
    }
    assert.fail("라운드 루프가 끝나지 않음");
});

test("토론 흐름: 메시지 상한에 닿으면 max_messages", () => {
    const d = newDiscussion({ responders: ["u1"], addressed: new Set() });
    for (let i = 0; i < 10; i++) recordTurn(d, "u1", { visible: true, text: "@베타", members: MEMBERS });
    const result = nextRound(d);
    assert.equal(result.done, true);
    assert.equal(result.reason, "max_messages");
});

test("토론 흐름: settled가 아닌 종료는 capped로 표시된다", () => {
    const d = newDiscussion({ responders: ["u1"], addressed: new Set() });
    for (let i = 0; i < 10; i++) recordTurn(d, "u1", { visible: true, text: "@베타", members: MEMBERS });
    assert.equal(nextRound(d).capped, true);
});

test("mustReply: 첫 턴이고 큐가 비면 응답해야 한다", () => {
    const d = newDiscussion({ responders: [], addressed: new Set() });
    assert.equal(mustReply(d, "u1"), true);
});

test("mustReply: 지목되었으면 응답", () => {
    const d = newDiscussion({ responders: ["u2"], addressed: new Set(["u2"]) });
    assert.equal(mustReply(d, "u2"), true);
});

test("mustReply: 아무 관련 없으면 응답하지 않는다", () => {
    const d = newDiscussion(firstRound("아무 말", MEMBERS));
    recordTurn(d, "u1", { visible: true, text: "답", members: MEMBERS });
    assert.equal(mustReply(d, "u3"), false);
});

test("calledBy: 사용자 지목과 에이전트 호출을 구분한다", () => {
    const d = newDiscussion(firstRound("@베타 와줘", MEMBERS));
    assert.equal(calledBy(d, "u2"), "user");
    assert.equal(calledBy(d, "u3"), null);

    recordTurn(d, "u1", { visible: true, text: "@gamma 확인", members: MEMBERS });
    assert.equal(calledBy(d, "u3"), "u1");
});

test("pendingCalls: 실패한 대상은 제외", () => {
    const d = newDiscussion(firstRound("@알파 시작", MEMBERS));
    recordTurn(d, "u1", { visible: true, text: "@베타 @gamma", members: MEMBERS });
    d.failed.add("u2");
    assert.deepEqual(pendingCalls(d), ["u3"]);
});

test("pendingCalls: 호출 뒤에 이미 말했으면 제외", () => {
    const d = newDiscussion(firstRound("@알파 시작", MEMBERS));
    recordTurn(d, "u1", { visible: true, text: "@베타", members: MEMBERS });
    recordTurn(d, "u2", { visible: true, text: "응답", members: MEMBERS });
    assert.deepEqual(pendingCalls(d), []);
});

test("pendingCalls: 중복 대기 없음", () => {
    const d = newDiscussion(firstRound("@알파 시작", MEMBERS));
    recordTurn(d, "u1", { visible: true, text: "@베타", members: MEMBERS });
    recordTurn(d, "u2", { visible: false, text: "", members: MEMBERS });
    recordTurn(d, "u3", { visible: true, text: "@베타 또", members: MEMBERS });
    assert.deepEqual(pendingCalls(d), ["u2"]);
});

test("quoteBody: 제어 블록을 인용으로 바꾸고 개행을 들여쓴다", () => {
    assert.equal(quoteBody("[Group chat: X] 안녕"), "[quoted Group chat: X] 안녕");
    assert.equal(quoteBody("첫줄\n둘째줄"), "첫줄\n    둘째줄");
    assert.equal(quoteBody("  공백  "), "공백");
});

test("quoteBody: 길면 자르고 표시", () => {
    const out = quoteBody("a".repeat(50), 10);
    assert.equal(out, `${"a".repeat(10)} … [truncated]`);
});

test("formatLines: 오래된 것부터 순서대로", () => {
    assert.deepEqual(
        formatLines([
            { who: "a", text: "1" },
            { who: "b", text: "2" },
        ]),
        ["a: 1", "b: 2"],
    );
});

test("formatLines: 예산을 넘으면 앞쪽을 생략 표시로 대체", () => {
    const entries = [
        { who: "a", text: "x".repeat(20) },
        { who: "b", text: "y".repeat(20) },
        { who: "c", text: "z".repeat(20) },
    ];
    const lines = formatLines(entries, 50);
    assert.equal(lines.length, 3, "생략 표시 + 마지막 두 줄");
    assert.equal(lines[0], "(1 earlier message omitted)");
    assert.deepEqual(lines.slice(1), [`b: ${"y".repeat(20)}`, `c: ${"z".repeat(20)}`]);
});

test("formatLines: 첨부 파일을 함께 표시", () => {
    const lines = formatLines([{ who: "a", text: "봐", files: ["/tmp/a.png", null] }]);
    assert.deepEqual(lines, ["a: 봐 [attached: /tmp/a.png]"]);
});

// 불변 조건: 단일 긴 줄도 예산 안으로 자른다.
test("불변 조건: 단일 줄도 예산을 넘지 않는다", () => {
    const long = "가".repeat(100);
    for (const budget of [10, 50, 200]) {
        const lines = formatLines([{ who: "a", text: long }], budget);
        assert.equal(lines.length, 1);
        assert.ok(lines[0].length <= budget, `예산 ${budget}, 실제 ${lines[0].length}`);
        const raw = `a: ${long}`;
        if (raw.length > budget) assert.match(lines[0], /…/, "예산을 넘으면 잘렸음을 표시한다");
    }
});

test("불변 조건: 기본 예산에서는 출력이 예산을 크게 넘지 않는다", () => {
    const entries = Array.from({ length: 50 }, (_, i) => ({ who: `u${i}`, text: "x".repeat(700) }));
    const lines = formatLines(entries);
    const total = lines.join("\n").length;
    assert.ok(total <= CATCH_UP_MAX_CHARS + 8_100, `총 길이 ${total}`);
});

test("catchUpText: 로스터와 안내 문구를 만든다", () => {
    const text = catchUpText({
        groupName: "테스트방",
        me: { name: "알파" },
        others: [{ name: "베타", persona: "첫 줄 성격\n둘째 줄" }],
        lines: ["베타: 안녕"],
        caller: "user",
        mustReply: true,
    });
    assert.match(text, /\[Group chat: 테스트방\]/);
    assert.match(text, /You are 알파/);
    assert.match(text, /- 베타: 첫 줄 성격/);
    assert.match(text, /베타: 안녕/);
    assert.match(text, /The user addressed you directly/);
    assert.ok(!text.includes("둘째 줄"));
});

test("catchUpText: 호출자와 강제 응답에 따라 안내가 달라진다", () => {
    const base = { groupName: "g", me: { name: "나" }, others: [], lines: [] };
    assert.match(catchUpText({ ...base, caller: "베타", mustReply: true }), /베타 mentioned you/);
    assert.match(catchUpText({ ...base, caller: null, mustReply: true }), /No one has answered/);
    assert.match(catchUpText({ ...base, caller: null, mustReply: false }), /__SILENT__/);
});

test("catchUpText: 멤버가 없으면 (none)으로 표시", () => {
    const text = catchUpText({ groupName: "g", me: { name: "나" }, others: [], lines: [], caller: null, mustReply: false });
    assert.match(text, /- \(none\)/);
    assert.match(text, /\(none\)/);
});

test("catchUpText: 페르소나는 160자로 자른다", () => {
    const text = catchUpText({
        groupName: "g",
        me: { name: "나" },
        others: [{ name: "베타", persona: "가".repeat(300) }],
        lines: [],
        caller: null,
        mustReply: false,
    });
    assert.ok(text.includes("가".repeat(160)) && !text.includes("가".repeat(161)));
});

// ── 변이 테스트가 찾은 구멍 ──────────────────────────────

test("characterization: 상수 값", () => {
    assert.equal(MAX_ROUNDS, 3);
    assert.equal(MAX_MESSAGES, 10);
    assert.equal(CATCH_UP_MAX_CHARS, 32_000);
    assert.equal(CATCH_UP_MAX_LINE_CHARS, 8_000);
    assert.equal(FIRST_CATCH_UP_TURNS, 20);
});

test("불변 조건: 라운드는 MAX_ROUNDS - 1을 넘지 않는다", () => {
    const d = newDiscussion(firstRound("@알파 시작", MEMBERS));
    const rounds = [];
    for (let i = 0; i < 20; i++) {
        rounds.push(d.round);
        recordTurn(d, "u1", { visible: true, text: "@베타 계속", members: MEMBERS });
        const result = nextRound(d);
        if (result.done) {
            assert.equal(result.reason, "max_rounds");
            assert.equal(result.capped, true);
            break;
        }
    }
    assert.equal(Math.max(...rounds), MAX_ROUNDS - 1, `관측된 라운드: ${rounds.join(",")}`);
});

test("characterization: 메시지 상한에 닿아도 대기 호출이 없으면 capped는 거짓", () => {
    const d = newDiscussion({ responders: ["u1"], addressed: new Set() });
    for (let i = 0; i < MAX_MESSAGES; i++) recordTurn(d, "u1", { visible: true, text: "멘션 없음", members: MEMBERS });
    assert.deepEqual(pendingCalls(d), []);
    const result = nextRound(d);
    assert.equal(result.reason, "max_messages");
    assert.equal(result.capped, false, "대기 호출이 없는데 capped면 안 된다");
});

test("characterization: quoteBody는 예산과 정확히 같으면 자르지 않는다", () => {
    const exact = "a".repeat(10);
    assert.equal(quoteBody(exact, 10), exact);
    assert.ok(!quoteBody(exact, 10).includes("truncated"));
});

test("characterization: quoteBody는 예산을 1 넘으면 자른다", () => {
    assert.equal(quoteBody("a".repeat(11), 10), `${"a".repeat(10)} … [truncated]`);
});

test("characterization: quoteBody는 줄마다 8,000자까지만 보낸다", () => {
    const out = quoteBody("a".repeat(9_000));
    assert.equal(out, `${"a".repeat(8_000)} … [truncated]`);
});

test("characterization: 아무도 말하지 않은 라운드는 settled이고 capped가 아니다", () => {
    const d = newDiscussion({ responders: ["u1"], addressed: new Set() });
    assert.deepEqual(nextRound(d), { done: true, reason: "settled", capped: false });
});

test("characterization: 호출이 모두 해소되면 settled이고 capped가 아니다", () => {
    const d = newDiscussion(firstRound("@알파 시작", MEMBERS));
    recordTurn(d, "u1", { visible: true, text: "@베타 확인", members: MEMBERS });
    recordTurn(d, "u2", { visible: true, text: "완료", members: MEMBERS });
    assert.deepEqual(pendingCalls(d), []);
    assert.deepEqual(nextRound(d), { done: true, reason: "settled", capped: false });
});

test("characterization: mustReply는 세 조건이 모두 맞아야 참이다", () => {
    const fresh = () => newDiscussion({ responders: [], addressed: new Set() });

    const allTrue = fresh();
    assert.equal(mustReply(allTrue, "u2"), true);

    const wrongRound = fresh();
    wrongRound.round = 1;
    assert.equal(mustReply(wrongRound, "u2"), false, "라운드가 0이 아니면 거짓");

    const alreadySpoke = fresh();
    alreadySpoke.spokeThisRound = 1;
    assert.equal(mustReply(alreadySpoke, "u2"), false, "이번 라운드에 이미 말했으면 거짓");

    const hasQueue = fresh();
    hasQueue.queue = ["u1"];
    assert.equal(mustReply(hasQueue, "u2"), false, "대기 큐가 있으면 거짓");
});
