import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import {
    applyOps,
    describeOp,
    normalizeStoredStyle,
    normalizeStyleText,
    parseDecision,
    resolveTarget,
    runSweepAgent,
    validateOp,
} from "../../codes/lib/dreaming/sweep.js";
import { makeTempDir, writeFile } from "../helpers/fs-fixture.js";

function makeTargets(root) {
    const shared = path.join(root, "memory.md");
    const agent = path.join(root, "agents/main/memory.md");
    writeFile(root, "memory.md", "## User\n- old fact\n");
    writeFile(root, "agents/main/memory.md", "## Tools\n- uses A and A\n");
    return {
        shared,
        agent,
        targets: [
            { target: "shared", label: "memory.md", filePath: shared, cap: 40000 },
            { target: "main", label: "main/memory.md", filePath: agent, cap: 20000 },
        ],
    };
}

const MIDDLE_DOT = "\u00b7";
const EM_DASH = "\u2014";

test("normalizeStyleText: 문장부호를 정리하고 코드, URL, 인용한 기호는 건드리지 않는다", () => {
    const input = [
        "## User",
        `- 종가${MIDDLE_DOT}등락${MIDDLE_DOT}거래대금 ${EM_DASH} 신뢰도 1순위`,
        `- \`종가${MIDDLE_DOT}등락\` 코드 ${EM_DASH} 그대로`,
        `- URL https://example.com/a${MIDDLE_DOT}b${EM_DASH}c 유지`,
        `- 값 '${EM_DASH}'은 그대로, 값 "${MIDDLE_DOT}"도 그대로`,
        `- A → B /path 유지`,
        `- 끝에 남은 구분자${MIDDLE_DOT}`,
        "```",
        `a${MIDDLE_DOT}b ${EM_DASH} c`,
        "```",
    ].join("\n");
    const expected = [
        "## User",
        "- 종가, 등락, 거래대금. 신뢰도 1순위",
        `- \`종가${MIDDLE_DOT}등락\` 코드. 그대로`,
        `- URL https://example.com/a${MIDDLE_DOT}b${EM_DASH}c 유지`,
        `- 값 '${EM_DASH}'은 그대로, 값 "${MIDDLE_DOT}"도 그대로`,
        "- A → B /path 유지",
        "- 끝에 남은 구분자",
        "```",
        `a${MIDDLE_DOT}b ${EM_DASH} c`,
        "```",
    ].join("\n");
    const once = normalizeStyleText(input);
    assert.equal(once, expected);
    assert.equal(normalizeStyleText(once), expected);
});

test("normalizeStyleText: skipSetup은 Setup 절만 그대로 두고 나머지 절을 정리한다", () => {
    const input = `## Setup\n- lang${MIDDLE_DOT}form ${EM_DASH} keep\n## User\n- a${MIDDLE_DOT}b ${EM_DASH} c\n`;
    assert.equal(normalizeStyleText(input, { skipSetup: true }), `## Setup\n- lang${MIDDLE_DOT}form ${EM_DASH} keep\n## User\n- a, b. c\n`);
});

test("normalizeStoredStyle: 메모리와 사용자 스킬의 문장부호를 정리하고 Setup 절은 보존한다", (t) => {
    const root = makeTempDir(t);
    const skillsDir = path.join(root, "skills");
    writeFile(root, "memory.md", `## Setup\n- a${MIDDLE_DOT}b ${EM_DASH} c\n## User\n- x${MIDDLE_DOT}y ${EM_DASH} z\n`);
    writeFile(root, "agents/main/memory.md", `## User\n- p${EM_DASH}q\n`);
    writeFile(skillsDir, "alpha/SKILL.md", `---\nname: alpha\n---\n- m${MIDDLE_DOT}n ${EM_DASH} o\n`);
    writeFile(skillsDir, "orphan/notes.md", `- s${MIDDLE_DOT}t\n`);
    const targets = [
        { target: "shared", filePath: path.join(root, "memory.md") },
        { target: "main", filePath: path.join(root, "agents/main/memory.md") },
        { target: "missing", filePath: path.join(root, "missing.md") },
    ];

    assert.equal(normalizeStoredStyle(targets, { skillsDir }), 3);
    assert.equal(fs.readFileSync(path.join(root, "memory.md"), "utf8"), `## Setup\n- a${MIDDLE_DOT}b ${EM_DASH} c\n## User\n- x, y. z\n`);
    assert.equal(fs.readFileSync(path.join(root, "agents/main/memory.md"), "utf8"), "## User\n- p. q\n");
    assert.equal(fs.readFileSync(path.join(skillsDir, "alpha/SKILL.md"), "utf8"), `---\nname: alpha\n---\n- m, n. o\n`);
    assert.equal(fs.readFileSync(path.join(skillsDir, "orphan/notes.md"), "utf8"), `- s${MIDDLE_DOT}t\n`);
    assert.equal(normalizeStoredStyle(targets, { skillsDir }), 0);
});

test("resolveTarget: 공유, 에이전트를 찾고 주제 파일 대상은 거부한다", (t) => {
    const root = makeTempDir(t);
    const { targets, shared, agent } = makeTargets(root);

    assert.equal(resolveTarget({ target: "shared" }, targets).filePath, shared);
    assert.equal(resolveTarget({ target: "main" }, targets).filePath, agent);
    assert.equal(resolveTarget({ target: "main", file: "학교.md" }, targets), null);
    assert.equal(resolveTarget({ target: "shared", file: "학교.md" }, targets), null);
    assert.equal(resolveTarget({ target: "unknown" }, targets), null);
    assert.equal(resolveTarget({}, targets).filePath, shared);
});

test("validateOp: op별 필수 값과 Setup 보호를 검사한다", (t) => {
    const root = makeTempDir(t);
    const { targets } = makeTargets(root);

    assert.equal(validateOp({ op: "add", target: "shared", section: "User", text: "fact" }, targets), null);
    assert.equal(validateOp({ op: "add", target: "main", file: "학교.md", text: "fact" }, targets), "unknown target");
    assert.equal(validateOp({ op: "add", target: "shared", section: "Setup", text: "fact" }, targets), "Setup section is off-limits");
    assert.equal(validateOp({ op: "add", target: "shared", text: "  " }, targets), "add needs text");
    assert.equal(validateOp({ op: "replace", target: "shared", find: "x" }, targets), "replace needs text");
    assert.equal(validateOp({ op: "replace", target: "shared", text: "y" }, targets), "replace needs find");
    assert.equal(validateOp({ op: "remove", target: "shared" }, targets), "remove needs find");
    assert.equal(validateOp({ op: "move", target: "shared" }, targets), "unknown destination");
    assert.equal(validateOp({ op: "move", target: "shared", to: "shared", find: "x" }, targets), "move needs a different target");
    assert.equal(validateOp({ op: "move", target: "shared", to: "main", find: "x" }, targets), null);
    assert.equal(validateOp({ op: "move", target: "shared", to: "main", find: "x", section: "Setup" }, targets), "Setup section is off-limits");
    assert.equal(validateOp({ op: "add", target: "main", text: "x" }, targets), null);
    assert.equal(validateOp(null, targets), "not an object");
});

test("applyOps: 공유, 에이전트 메모리에 추가, 교체, 삭제를 적용한다", (t) => {
    const root = makeTempDir(t);
    const { targets, shared, agent } = makeTargets(root);

    const results = applyOps(
        [
            { op: "add", target: "shared", section: "User", text: "new fact" },
            { op: "replace", target: "main", find: "uses A and A", text: "uses A" },
        ],
        { targets },
    );

    assert.deepEqual(
        results.map((r) => [r.ok, r.detail]),
        [
            [true, "memory.md"],
            [true, "main/memory.md"],
        ],
    );
    assert.equal(fs.readFileSync(shared, "utf8"), "## User\n- old fact\n- new fact\n");
    assert.equal(fs.readFileSync(agent, "utf8"), "## Tools\n- uses A\n");
});

test("applyOps: Setup 절 안의 수정과 중복 find, 없는 find를 거부한다", (t) => {
    const root = makeTempDir(t);
    writeFile(root, "memory.md", "## Setup\ntoken = abc\n## User\n- a\n- a\n");
    writeFile(root, "agents/main/memory.md", "## Tools\n- x\n");
    const targets = [
        { target: "shared", label: "memory.md", filePath: path.join(root, "memory.md"), cap: 40000 },
        { target: "main", label: "main/memory.md", filePath: path.join(root, "agents/main/memory.md"), cap: 20000 },
    ];

    const results = applyOps(
        [
            { op: "replace", target: "shared", find: "token = abc", text: "token = xyz" },
            { op: "remove", target: "shared", find: "- a" },
            { op: "remove", target: "shared", find: "- 없음" },
        ],
        { targets },
    );

    assert.deepEqual(
        results.map((r) => [r.ok, r.detail]),
        [
            [false, "find lands inside ## Setup"],
            [false, "find not unique or not found"],
            [false, "find not unique or not found"],
        ],
    );
    assert.equal(fs.readFileSync(path.join(root, "memory.md"), "utf8"), "## Setup\ntoken = abc\n## User\n- a\n- a\n");
});

test("applyOps: 작업 수 제한 없이 모든 작업을 적용한다", (t) => {
    const root = makeTempDir(t);
    const { targets, shared } = makeTargets(root);
    writeFile(root, "memory.md", "## User\n- old fact\n");
    const ops = Array.from({ length: 12 }, (_, i) => ({ op: "add", target: "shared", section: "User", text: `fact ${i + 1}` }));

    const results = applyOps(ops, { targets });

    assert.equal(
        results.every((r) => r.ok),
        true,
    );
    const lines = fs.readFileSync(shared, "utf8").trimEnd().split("\n");
    assert.equal(lines.length, 14);
});

test("parseDecision: ops, skillOps, routines, summary를 읽고 JSON이 없으면 실패한다", () => {
    const decision = parseDecision(
        'text {"ops":[{"op":"add","target":"shared","text":"fact"}],"skillOps":[{"op":"remove","skill":"a"}],"routines":[{"target":"main"}],"summary":"done"} tail',
    );
    assert.equal(decision.ops.length, 1);
    assert.equal(decision.skillOps[0].skill, "a");
    assert.equal(decision.routines.length, 1);
    assert.equal(decision.summary, "done");
    assert.throws(() => parseDecision("no json"), /no JSON object/);
});

test("applyOps: 잘못된 스코프의 항목을 move로 다른 메모리로 옮긴다", (t) => {
    const root = makeTempDir(t);
    const { targets, shared, agent } = makeTargets(root);

    const results = applyOps(
        [{ op: "move", target: "main", to: "shared", section: "User", find: "- uses A and A", text: "Uses A", reason: "shared preference" }],
        { targets },
    );

    assert.deepEqual(
        results.map((r) => [r.ok, r.detail]),
        [[true, "main/memory.md -> memory.md"]],
    );
    assert.equal(fs.readFileSync(agent, "utf8").includes("uses A"), false);
    assert.equal(fs.readFileSync(shared, "utf8"), "## User\n- old fact\n- Uses A\n");
});

test("applyOps: move는 원본을 찾지 못하거나 중복이면 아무 파일도 바꾸지 않는다", (t) => {
    const root = makeTempDir(t);
    writeFile(root, "memory.md", "## User\n- dup\n- dup\n");
    writeFile(root, "agents/main/memory.md", "## Tools\n- unique\n");
    const targets = [
        { target: "shared", label: "memory.md", filePath: path.join(root, "memory.md"), cap: 40000 },
        { target: "main", label: "main/memory.md", filePath: path.join(root, "agents/main/memory.md"), cap: 20000 },
    ];

    const results = applyOps(
        [
            { op: "move", target: "shared", to: "main", section: "Tools", find: "- dup", text: "dup" },
            { op: "move", target: "main", to: "shared", section: "User", find: "- missing", text: "missing" },
        ],
        { targets },
    );

    assert.deepEqual(
        results.map((r) => [r.ok, r.detail]),
        [
            [false, "find not unique or not found"],
            [false, "find not unique or not found"],
        ],
    );
    assert.equal(fs.readFileSync(path.join(root, "memory.md"), "utf8"), "## User\n- dup\n- dup\n");
    assert.equal(fs.readFileSync(path.join(root, "agents/main/memory.md"), "utf8"), "## Tools\n- unique\n");
});

test("describeOp: move는 원본과 대상을 표시한다", () => {
    assert.equal(describeOp({ op: "move", target: "main", to: "shared", section: "User", text: "fact" }), 'move main->shared/User "fact"');
});

test("describeOp: 절과 대상을 표시한다", () => {
    assert.equal(describeOp({ op: "add", target: "main", section: "학교", text: "fact" }), 'add on main/학교 "fact"');
    assert.equal(describeOp({ op: "remove", target: "shared", find: "- old" }), 'remove on shared "- old"');
});

test("불변 조건: 드림 스윕과 세션 리뷰는 외부 검색으로 쉽게 찾을 수 있는 공개 정보를 저장하지 않고 삭제한다", () => {
    const sweep = fs.readFileSync(new URL("../../codes/lib/dreaming/sweep.js", import.meta.url), "utf8");
    const review = fs.readFileSync(new URL("../../codes/lib/dreaming/review.js", import.meta.url), "utf8");

    assert.match(sweep, /external search can easily recover/);
    assert.match(sweep, /Delete it even when it mentions that the user asked or what the assistant replied/);
    assert.match(sweep, /Delete entries that only restate easily searchable public information/);
    assert.match(sweep, /Skills hold reusable procedures, not public reference dumps/);
    assert.match(review, /Do not write public facts that an external search can easily recover/);
    assert.match(review, /delete the whole entry even when it mentions that the user asked or what you replied/);
    assert.match(review, /The same applies to skills/);
});

function toolCall(id, name, args) {
    return { id, type: "function", function: { name, arguments: JSON.stringify(args) } };
}

function toolReply(toolCalls) {
    return { choices: [{ message: { role: "assistant", content: null, tool_calls: toolCalls } }] };
}

function textReply(content) {
    return { choices: [{ message: { role: "assistant", content } }] };
}

test("runSweepAgent: 도구 호출을 실행하고 결과를 대화에 붙인 뒤 최종 JSON을 읽는다", async () => {
    const requests = [];
    const toolLog = [];
    const replies = [
        toolReply([toolCall("call_1", "sweep_read_memory", { target: "shared" })]),
        textReply('{"ops":[{"op":"add","target":"shared","text":"fact"}],"skillOps":[],"routines":[],"summary":"ok"}'),
    ];
    const llm = {
        complete(request) {
            requests.push({ ...request, messages: [...request.messages] });
            return replies.shift();
        },
    };

    const result = await runSweepAgent({
        llm,
        messages: [{ role: "system", content: "sys" }],
        executeTool: (name, args) => {
            toolLog.push([name, args]);
            return { content: "## User\n- a\n" };
        },
    });

    assert.equal(result.rounds, 2);
    assert.equal(result.toolCalls, 1);
    assert.equal(result.decision.summary, "ok");
    assert.deepEqual(result.decision.ops, [{ op: "add", target: "shared", text: "fact" }]);
    assert.deepEqual(toolLog, [["sweep_read_memory", { target: "shared" }]]);
    assert.equal(requests[0].tool_choice, "auto");
    assert.ok(Array.isArray(requests[0].tools));
    assert.deepEqual(requests[1].messages.at(-1), {
        role: "tool",
        tool_call_id: "call_1",
        content: JSON.stringify({ content: "## User\n- a\n" }),
    });
});

test("runSweepAgent: 마지막 턴에는 도구를 빼고 JSON만 요구한다", async () => {
    const requests = [];
    const replies = [toolReply([toolCall("call_1", "sweep_list_memory", {})]), textReply('{"summary":"done"}')];
    const llm = {
        complete(request) {
            requests.push({ ...request, messages: [...request.messages] });
            return replies.shift();
        },
    };

    const result = await runSweepAgent({
        llm,
        messages: [{ role: "system", content: "sys" }],
        maxRounds: 2,
        executeTool: () => ({ targets: [] }),
    });

    assert.equal(result.rounds, 2);
    assert.equal("tools" in requests[1], false);
    assert.equal(result.decision.summary, "done");
});

test("runSweepAgent: 도구 호출 수 상한을 넘기면 오류 결과를 남기고 더 실행하지 않는다", async () => {
    const requests = [];
    const toolLog = [];
    const replies = [
        toolReply([toolCall("call_1", "sweep_read_memory", { target: "shared" }), toolCall("call_2", "sweep_read_memory", { target: "main" })]),
        textReply('{"summary":"done"}'),
    ];
    const llm = {
        complete(request) {
            requests.push({ ...request, messages: [...request.messages] });
            return replies.shift();
        },
    };

    const result = await runSweepAgent({
        llm,
        messages: [{ role: "system", content: "sys" }],
        maxToolCalls: 1,
        executeTool: (name, args) => {
            toolLog.push([name, args]);
            return { content: "ok" };
        },
    });

    assert.equal(result.toolCalls, 1);
    assert.deepEqual(toolLog, [["sweep_read_memory", { target: "shared" }]]);
    const limitMessage = requests[1].messages.find((message) => message.tool_call_id === "call_2");
    assert.deepEqual(JSON.parse(limitMessage.content), { error: "tool call limit reached" });
});

test("runSweepAgent: JSON이 아니면 도구를 빼고 한 번 더 요청한다", async () => {
    const requests = [];
    const replies = [textReply("not json"), textReply('{"summary":"fixed"}')];
    const llm = {
        complete(request) {
            requests.push({ ...request, messages: [...request.messages] });
            return replies.shift();
        },
    };

    const result = await runSweepAgent({
        llm,
        messages: [{ role: "system", content: "sys" }],
        executeTool: () => ({}),
    });

    assert.equal(result.rounds, 2);
    assert.equal(result.decision.summary, "fixed");
    assert.equal("tools" in requests[1], false);
    assert.match(requests[1].messages.at(-1).content, /not a valid JSON object/);
});

test("runSweepAgent: 잘못된 인자와 도구 예외를 오류 결과로 돌려주고 JSON이 끝내 없으면 실패한다", async () => {
    const requests = [];
    const badArgs = { id: "call_bad", type: "function", function: { name: "sweep_read_memory", arguments: "{bad" } };
    const replies = [toolReply([badArgs, toolCall("call_throw", "sweep_read_memory", { target: "main" })]), textReply('{"summary":"done"}')];
    const llm = {
        complete(request) {
            requests.push({ ...request, messages: [...request.messages] });
            return replies.shift();
        },
    };

    const result = await runSweepAgent({
        llm,
        messages: [{ role: "system", content: "sys" }],
        executeTool: () => {
            throw new Error("boom");
        },
    });

    assert.equal(result.toolCalls, 1);
    const toolMessages = requests[1].messages.filter((message) => message.role === "tool");
    assert.deepEqual(
        toolMessages.map((message) => JSON.parse(message.content)),
        [{ error: "arguments must be a JSON object" }, { error: "boom" }],
    );

    const failingLlm = {
        complete() {
            return textReply("still not json");
        },
    };
    await assert.rejects(
        runSweepAgent({ llm: failingLlm, messages: [{ role: "system", content: "sys" }], maxRounds: 2, executeTool: () => ({}) }),
        /no JSON object/,
    );
});
