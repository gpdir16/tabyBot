import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { localDateKey, pruneSnapshots, takeDailySnapshot } from "../../codes/lib/dreaming/backup.js";
import { makeTempDir, writeFile } from "../helpers/fs-fixture.js";

test("localDateKey: 시간대에 따라 사용자 날짜를 정확히 계산한다", () => {
    const now = new Date("2026-12-16T15:30:00.000Z");
    assert.equal(localDateKey(now, "UTC"), "2026-12-16");
    assert.equal(localDateKey(now, "Asia/Seoul"), "2026-12-17");
    assert.equal(localDateKey(now, "America/Los_Angeles"), "2026-12-16");
});

test("takeDailySnapshot: 공용 메모리와 에이전트 작업 문서, 사용자 스킬을 하루 한 번 복사한다", async (t) => {
    const root = makeTempDir(t);
    const userDir = path.join(root, "user");
    const backupsDir = path.join(userDir, "system", "backups");
    writeFile(userDir, "agents/memory.md", "# Memory\n\nfact\n");
    writeFile(userDir, "agents/agent-x/memory.md", "# agent-x memory\n");
    writeFile(userDir, "agents/agent-x/work/주제.md", "## 주제\n\n내용\n");
    writeFile(userDir, "agents/agent-x/work/큰파일.pdf", "%PDF-1.7\n");
    writeFile(userDir, "skills/foo/SKILL.md", "---\nname: foo\ndescription: does foo\n---\nbody\n");
    writeFile(userDir, "skills/foo/helper.py", "print(1)\n");
    writeFile(userDir, "skills/고아폴더/note.txt", "orphan\n");
    writeFile(userDir, "mcp.json", "{}\n");

    const now = new Date("2026-12-16T03:00:00.000Z");
    const first = await takeDailySnapshot({ userDir, timeZone: "UTC", now });

    assert.equal(first.skipped, false);
    assert.equal(first.date, "2026-12-16");
    assert.equal(first.dir, path.join(backupsDir, "2026-12-16"));
    assert.equal(first.copied, 6);
    assert.equal(fs.readFileSync(path.join(first.dir, "memory.md"), "utf8"), "# Memory\n\nfact\n");
    assert.equal(fs.readFileSync(path.join(first.dir, "agents/agent-x/memory.md"), "utf8"), "# agent-x memory\n");
    assert.equal(fs.readFileSync(path.join(first.dir, "agents/agent-x/work/주제.md"), "utf8"), "## 주제\n\n내용\n");
    assert.equal(fs.existsSync(path.join(first.dir, "agents/agent-x/work/큰파일.pdf")), false);
    assert.equal(fs.readFileSync(path.join(first.dir, "skills/foo/helper.py"), "utf8"), "print(1)\n");
    assert.equal(fs.existsSync(path.join(first.dir, "skills/고아폴더/note.txt")), true);
    assert.equal(fs.existsSync(path.join(first.dir, "mcp.json")), false);

    const second = await takeDailySnapshot({ userDir, timeZone: "UTC", now: new Date("2026-12-16T22:00:00.000Z") });
    assert.equal(second.skipped, true);
    assert.equal(second.date, "2026-12-16");
    assert.equal(second.copied, 0);
});

test("takeDailySnapshot: 없는 폴더가 있어도 실패하지 않는다", async (t) => {
    const root = makeTempDir(t);
    const userDir = path.join(root, "user");
    fs.mkdirSync(userDir, { recursive: true });
    const result = await takeDailySnapshot({ userDir, timeZone: "UTC", now: new Date("2026-12-16T03:00:00.000Z") });
    assert.equal(result.skipped, false);
    assert.equal(result.copied, 0);
    assert.equal(fs.existsSync(result.dir), true);
});

test("pruneSnapshots: 최근 14개만 남기고 오래된 날짜 폴더를 휴지통으로 옮긴다", async (t) => {
    const root = makeTempDir(t);
    const backups = path.join(root, "backups");
    for (let i = 1; i <= 15; i += 1) {
        const day = String(i).padStart(2, "0");
        writeFile(backups, `2026-11-${day}/memory.md`, `day ${day}\n`);
    }
    writeFile(backups, "not-a-date/keep.txt", "keep\n");

    const dropped = await pruneSnapshots(backups, 14);

    assert.deepEqual(dropped, ["2026-11-01"]);
    assert.equal(fs.existsSync(path.join(backups, "2026-11-01")), false);
    assert.equal(fs.existsSync(path.join(backups, "2026-11-02")), true);
    assert.equal(fs.existsSync(path.join(backups, "2026-11-15")), true);
    assert.equal(fs.existsSync(path.join(backups, "not-a-date/keep.txt")), true);
    const trash = JSON.parse(fs.readFileSync(path.join(root, "trash/index.json"), "utf8"));
    assert.equal(trash.items.length, 1);
    assert.equal(trash.items[0].name, "2026-11-01");
    assert.equal(trash.items[0].originalPath, path.join(backups, "2026-11-01"));
    assert.deepEqual(await pruneSnapshots(path.join(root, "missing"), 14), []);
});

test("takeDailySnapshot: 새 스냅샷이 15번째가 되면 가장 오래된 것을 휴지통으로 옮긴다", async (t) => {
    const root = makeTempDir(t);
    const userDir = path.join(root, "user");
    const backupsDir = path.join(userDir, "system", "backups");
    writeFile(userDir, "agents/memory.md", "m\n");
    for (let i = 1; i <= 14; i += 1) {
        const day = String(i).padStart(2, "0");
        writeFile(backupsDir, `2026-11-${day}/memory.md`, `day ${day}\n`);
    }
    const result = await takeDailySnapshot({ userDir, timeZone: "UTC", now: new Date("2026-12-16T03:00:00.000Z") });
    assert.deepEqual(result.pruned, ["2026-11-01"]);
    assert.equal(fs.existsSync(path.join(backupsDir, "2026-11-01")), false);
    assert.equal(fs.existsSync(path.join(backupsDir, "2026-12-16/memory.md")), true);
    const trash = JSON.parse(fs.readFileSync(path.join(userDir, "system/trash/index.json"), "utf8"));
    assert.equal(trash.items[0].name, "2026-11-01");
});
