import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { applyOps, describeOp, parseDecision, resolveTarget, tailChunks, validateOp } from "../../codes/lib/dreaming/sweep.js";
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
        { maxOps: 10, targets },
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
        { maxOps: 10, targets },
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

test("applyOps: maxOps를 넘는 작업은 거부하고 앞의 변경은 유지한다", (t) => {
    const root = makeTempDir(t);
    const { targets, shared } = makeTargets(root);

    const results = applyOps(
        [
            { op: "remove", target: "shared", find: "- old fact" },
            { op: "add", target: "shared", section: "User", text: "later" },
        ],
        { maxOps: 1, targets },
    );

    assert.deepEqual(
        results.map((r) => [r.ok, r.detail]),
        [
            [true, "memory.md"],
            [false, "over per-run cap (1)"],
        ],
    );
    assert.equal(fs.readFileSync(shared, "utf8"), "## User\n");
});

test("tailChunks: 한도를 넘는 꼬리만 절 단위로 나누고 조각은 한도 이하다", () => {
    const text = `## A\n${"a".repeat(30)}\n## B\n${"b".repeat(30)}`;
    const chunks = tailChunks(text, 20);

    assert.ok(chunks.length > 1);
    assert.equal(
        chunks.every((c) => c.length <= 20),
        true,
    );
    assert.equal(chunks.join("").includes("b".repeat(30)), true);
    assert.equal(chunks.join("").includes("a".repeat(30)), false);
    assert.equal(chunks.join("").startsWith(`${"a".repeat(15)}\n`), true);
    assert.deepEqual(tailChunks(text, text.length), []);
    assert.deepEqual(tailChunks("", 20), []);

    const noHeading = "x".repeat(100);
    const pieces = tailChunks(noHeading, 30);
    assert.deepEqual(
        pieces.map((c) => c.length),
        [30, 30, 10],
    );
    assert.equal(pieces.join("").length, 70);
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
        { maxOps: 10, targets },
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
        { maxOps: 10, targets },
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
