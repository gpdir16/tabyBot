import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { SKILL_OP_TEXT_MAX, applySkillOps, describeSkillOp, listUserSkills, removeOrphanSkillDirs } from "../../codes/lib/dreaming/skills.js";
import { makeTempDir, writeFile } from "../helpers/fs-fixture.js";

function makeSkill(root, slug, body = "skill body\n") {
    writeFile(root, `${slug}/SKILL.md`, `---\nname: ${slug}\ndescription: desc of ${slug}\n---\n${body}`);
}

test("listUserSkills: SKILL.md가 있는 스킬만 요약을 읽고 고아 폴더는 hasSkill=false로 표시한다", (t) => {
    const root = makeTempDir(t);
    makeSkill(root, "alpha");
    writeFile(root, "orphan/screen.py", "print(1)\n");
    writeFile(root, ".hidden/SKILL.md", "hidden\n");

    const list = listUserSkills({ skillsDir: root });
    assert.deepEqual(
        list.map((s) => [s.slug, s.hasSkill, s.summary]),
        [
            ["alpha", true, "desc of alpha"],
            ["orphan", false, ""],
        ],
    );
});

test("removeOrphanSkillDirs: SKILL.md가 없는 사용자 스킬 폴더만 지운다", async (t) => {
    const root = makeTempDir(t);
    const trashDir = path.join(root, ".trash");
    makeSkill(root, "alpha");
    writeFile(root, "orphan/screen.py", "print(1)\n");
    writeFile(root, "not-a-skill.txt", "file\n");

    const removed = await removeOrphanSkillDirs({ skillsDir: root, trashDir });

    assert.deepEqual(removed, ["orphan"]);
    assert.equal(fs.existsSync(path.join(root, "orphan")), false);
    assert.equal(fs.existsSync(path.join(root, "alpha/SKILL.md")), true);
    assert.equal(fs.existsSync(path.join(root, "not-a-skill.txt")), true);
    const trash = JSON.parse(fs.readFileSync(path.join(trashDir, "index.json"), "utf8"));
    assert.equal(trash.items.length, 1);
    assert.equal(trash.items[0].name, "orphan");
    assert.equal(trash.items[0].originalPath, path.join(root, "orphan"));
    assert.deepEqual(await removeOrphanSkillDirs({ skillsDir: path.join(root, "missing"), trashDir }), []);
});

test("applySkillOps: replace는 한 번만 나오는 문자열만 바꾼다", async (t) => {
    const root = makeTempDir(t);
    makeSkill(root, "alpha", "line one\nline two\n");
    const results = await applySkillOps(
        [
            { op: "replace", skill: "alpha", find: "line two", text: "line 2" },
            { op: "replace", skill: "alpha", find: "missing", text: "x" },
            { op: "replace", skill: "alpha", find: "line", text: "x" },
        ],
        { skillsDir: root },
    );

    assert.deepEqual(
        results.map((r) => [r.ok, r.detail]),
        [
            [true, "alpha"],
            [false, "find not unique or not found"],
            [false, "find not unique or not found"],
        ],
    );
    const content = fs.readFileSync(path.join(root, "alpha/SKILL.md"), "utf8");
    assert.ok(content.endsWith("line one\nline 2\n"), content);
});

test("applySkillOps: append는 끝에 덧붙이고 remove는 폴더를 휴지통으로 옮긴다", async (t) => {
    const root = makeTempDir(t);
    const trashDir = path.join(root, ".trash");
    makeSkill(root, "alpha");
    makeSkill(root, "beta");
    const results = await applySkillOps(
        [
            { op: "append", skill: "alpha", text: "added" },
            { op: "remove", skill: "beta" },
        ],
        { skillsDir: root, trashDir },
    );
    assert.equal(
        results.every((r) => r.ok),
        true,
    );
    assert.ok(fs.readFileSync(path.join(root, "alpha/SKILL.md"), "utf8").endsWith("---\nskill body\n\nadded\n"));
    assert.equal(fs.existsSync(path.join(root, "beta")), false);
    const trash = JSON.parse(fs.readFileSync(path.join(trashDir, "index.json"), "utf8"));
    assert.equal(trash.items.length, 1);
    assert.equal(trash.items[0].name, "beta");
    assert.equal(trash.items[0].originalPath, path.join(root, "beta"));
});

test("applySkillOps: 잘못된 이름과 경로 이탈, 누락 파일, 긴 텍스트, 상한 초과를 거부한다", async (t) => {
    const root = makeTempDir(t);
    const trashDir = path.join(root, ".trash");
    makeSkill(root, "alpha");
    fs.mkdirSync(path.join(root, "broken"));
    const outside = makeTempDir(t);
    makeSkill(outside, "target");
    fs.symlinkSync(path.join(outside, "target"), path.join(root, "linked"));

    const results = await applySkillOps(
        [
            { op: "remove", skill: "../escape" },
            { op: "remove", skill: "linked" },
            { op: "replace", skill: "alpha", text: "x" },
            { op: "replace", skill: "alpha", find: "skill body", text: "   " },
            { op: "append", skill: "alpha", text: "x".repeat(SKILL_OP_TEXT_MAX + 1) },
            { op: "replace", skill: "broken", find: "a", text: "b" },
            { op: "bogus", skill: "alpha" },
            { op: "append", skill: "alpha", text: "ok" },
        ],
        { skillsDir: root, trashDir },
    );

    assert.deepEqual(
        results.map((r) => r.ok),
        [false, false, false, false, false, false, false, true],
    );
    assert.equal(results[0].detail, "unknown skill: ../escape");
    assert.equal(results[1].detail, "unknown skill: linked");
    assert.equal(results[2].detail, "replace needs find");
    assert.equal(results[3].detail, "empty text");
    assert.equal(results[4].detail, "text too long");
    assert.equal(results[5].detail, "SKILL.md missing");
    assert.equal(results[6].detail, "unknown op: bogus");
});

test("applySkillOps: 작업 수 제한 없이 모든 작업을 적용한다", async (t) => {
    const root = makeTempDir(t);
    makeSkill(root, "alpha");
    const results = await applySkillOps(
        [
            { op: "append", skill: "alpha", text: "a" },
            { op: "append", skill: "alpha", text: "b" },
        ],
        { skillsDir: root },
    );
    assert.deepEqual(
        results.map((r) => [r.ok, r.detail]),
        [
            [true, "alpha"],
            [true, "alpha"],
        ],
    );
});

test("describeSkillOp: 종류와 스킬 이름, 찾는 문자열을 보여준다", () => {
    assert.equal(describeSkillOp({ op: "replace", skill: "alpha", find: "old text" }), 'replace skill alpha "old text"');
    assert.equal(describeSkillOp({ op: "append", skill: "beta", text: "new text" }), 'append skill beta "new text"');
});
