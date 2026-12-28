import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { executeSweepTool, formatMemoryIndex, formatSkillIndex, memoryIndex, sweepToolDefinitions } from "../../codes/lib/dreaming/sweep-tools.js";
import { listUserSkills } from "../../codes/lib/dreaming/skills.js";
import { makeTempDir, writeFile } from "../helpers/fs-fixture.js";

function makeFixture(t) {
    const root = makeTempDir(t);
    const shared = writeFile(root, "memory.md", "## User\n- lives in Seoul\n## Setup\n- keep\n");
    const agent = writeFile(root, "agents/main/memory.md", "## Tools\n- uses A\n");
    const skillsDir = path.join(root, "skills");
    const bigSkillBody = "A".repeat(25000);
    writeFile(skillsDir, "alpha/SKILL.md", `---\nname: alpha\ndescription: first desc\n---\n${bigSkillBody}`);
    writeFile(skillsDir, "beta/SKILL.md", "---\nname: beta\ndescription: second desc\n---\nbody\n");
    const workRoot = path.join(root, "work");
    writeFile(workRoot, "notes/report.md", "# Report\nhello\n");
    writeFile(workRoot, "data.bin", "text\u0000binary");
    const outside = writeFile(root, "outside.txt", "secret outside\n");
    const symlink = path.join(workRoot, "link.md");
    fs.symlinkSync(outside, symlink);

    const targets = [
        { target: "shared", label: "memory.md", filePath: shared },
        { target: "main", label: "main/memory.md", filePath: agent },
    ];
    const agents = [{ id: "main", name: "Main", uuid: "uuid-main" }];
    const ctx = { targets, skillsDir, agents, workDirFor: () => workRoot };
    return { root, targets, skillsDir, workRoot, outside, ctx };
}

test("formatMemoryIndex: 대상과 절 목록, 글자 수를 보여준다", (t) => {
    const { targets } = makeFixture(t);

    assert.deepEqual(
        memoryIndex(targets).map((entry) => [entry.target, entry.label, entry.chars, entry.sections]),
        [
            ["shared", "memory.md", 41, ["User", "Setup"]],
            ["main", "main/memory.md", 18, ["Tools"]],
        ],
    );
    const text = formatMemoryIndex(targets);
    assert.ok(text.includes('### target "shared"'));
    assert.ok(text.includes("(41 chars)"));
    assert.ok(text.includes("- ## User\n- ## Setup"));
    assert.ok(text.includes('### target "main" (private memory, file "memory.md", only this agent\'s context) (18 chars)'));
});

test("sweep_list_memory와 sweep_read_memory: 전체 파일과 절을 읽고 오류를 알린다", (t) => {
    const { ctx } = makeFixture(t);

    const listed = executeSweepTool("sweep_list_memory", {}, ctx);
    assert.deepEqual(
        listed.targets.map((entry) => [entry.target, entry.sections]),
        [
            ["shared", ["User", "Setup"]],
            ["main", ["Tools"]],
        ],
    );

    const full = executeSweepTool("sweep_read_memory", { target: "shared" }, ctx);
    assert.equal(full.content, "## User\n- lives in Seoul\n## Setup\n- keep\n");

    const section = executeSweepTool("sweep_read_memory", { target: "shared", section: "User" }, ctx);
    assert.deepEqual(section, {
        target: "shared",
        label: "memory.md",
        section: "User",
        content: "## User\n- lives in Seoul",
    });

    assert.match(executeSweepTool("sweep_read_memory", { target: "shared", section: "Nope" }, ctx).error, /available: User, Setup/);
    assert.match(executeSweepTool("sweep_read_memory", { target: "missing" }, ctx).error, /unknown target: missing; available: shared, main/);
});

test("sweep_read_skill: 길이 제한 없이 SKILL.md 전체를 읽는다", (t) => {
    const { ctx } = makeFixture(t);

    const result = executeSweepTool("sweep_read_skill", { skill: "alpha" }, ctx);
    assert.equal(result.skill, "alpha");
    assert.equal(result.chars, `---\nname: alpha\ndescription: first desc\n---\n${"A".repeat(25000)}`.length);
    assert.ok(result.content.endsWith("A".repeat(25000)));
    assert.match(executeSweepTool("sweep_read_skill", { skill: "missing" }, ctx).error, /unknown skill: missing; available: alpha, beta/);
});

test("formatSkillIndex과 도구 목록: 스킬 요약을 보여주고 읽기 도구를 제공한다", (t) => {
    const { ctx, skillsDir } = makeFixture(t);
    const skills = listUserSkills({ skillsDir });

    const text = formatSkillIndex(skills);
    assert.ok(text.includes("- alpha | updated "));
    assert.ok(text.includes(`| ${`---\nname: alpha\ndescription: first desc\n---\n${"A".repeat(25000)}`.length} chars | first desc`));
    assert.ok(text.includes("| second desc"));
    assert.equal(formatSkillIndex([]), "(none)");

    const names = sweepToolDefinitions.map((tool) => tool.function.name);
    assert.deepEqual(names, [
        "sweep_list_memory",
        "sweep_read_memory",
        "sweep_read_skill",
        "sweep_list_workspace",
        "sweep_read_workspace",
        "session_search",
        "session_read",
    ]);
    assert.equal(executeSweepTool("nope", {}, ctx).error, "Unknown tool: nope");
});

test("sweep_list_workspace와 sweep_read_workspace: 작업 폴더의 문서만 읽는다", (t) => {
    const { ctx, root } = makeFixture(t);

    const listed = executeSweepTool("sweep_list_workspace", { agent: "Main" }, ctx);
    assert.deepEqual(listed, {
        agent: "main",
        files: [
            { path: "data.bin", bytes: 11 },
            { path: "notes/report.md", bytes: 15 },
        ],
    });

    const doc = executeSweepTool("sweep_read_workspace", { agent: "main", path: "notes/report.md" }, ctx);
    assert.equal(doc.content, "# Report\nhello\n");
    assert.equal(doc.path, "notes/report.md");

    assert.match(executeSweepTool("sweep_read_workspace", { agent: "main", path: "data.bin" }, ctx).error, /binary file/);
    assert.match(executeSweepTool("sweep_read_workspace", { agent: "main", path: "../outside.txt" }, ctx).error, /inside the agent workspace/);
    assert.match(
        executeSweepTool("sweep_read_workspace", { agent: "main", path: path.join(root, "outside.txt") }, ctx).error,
        /inside the agent workspace/,
    );
    assert.match(executeSweepTool("sweep_read_workspace", { agent: "main", path: "link.md" }, ctx).error, /inside the agent workspace/);
    assert.match(executeSweepTool("sweep_read_workspace", { agent: "main", path: "missing.md" }, ctx).error, /file not found/);
    assert.match(executeSweepTool("sweep_read_workspace", { agent: "ghost", path: "notes/report.md" }, ctx).error, /unknown agent/);
});
