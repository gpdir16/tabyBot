import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import {
    buildAgentMigrationPrompt,
    dispatchAgentMigrationTasks,
    getAgentMigrationErrors,
    getRunningAgentMigrationIds,
} from "../../codes/lib/migration/agent-tasks.js";
import { layoutOf } from "../../codes/lib/migration/layout.js";
import { makeTempDir, writeFile } from "../helpers/fs-fixture.js";

test("buildAgentMigrationPrompt: 시스템 요청임을 밝히고 짧게 전달한다", (t) => {
    const userDir = path.join(makeTempDir(t), "user");
    const L = layoutOf(userDir);
    const prompt = buildAgentMigrationPrompt({ userDir, agentId: "stock", mainAgentId: "main" });
    assert.match(prompt, /^System request:/);
    assert.ok(prompt.includes("This is not a user message."));
    assert.ok(prompt.includes(`${L.agentsDir}/stock`));
    assert.ok(prompt.includes(`${L.agentsDir}/stock/work`));
    assert.ok(prompt.includes(`${L.agentsDir}/stock/memory.md`));
    assert.ok(prompt.includes("Do not touch other agents' folders or anything under `system/`"));
    assert.ok(prompt.includes("request_file"));
    assert.equal(prompt.includes("shared memory file"), false);
    assert.equal(prompt.includes("user skills"), false);
    assert.equal(prompt.includes("bar.json"), false);
    assert.ok(prompt.split("\n").length <= 10);
});

test("buildAgentMigrationPrompt: main은 공용 메모리와 사용자 스킬도 맡는다", (t) => {
    const userDir = path.join(makeTempDir(t), "user");
    const L = layoutOf(userDir);
    const prompt = buildAgentMigrationPrompt({ userDir, agentId: "main", mainAgentId: "main" });
    assert.ok(prompt.includes(L.sharedMemory));
    assert.ok(prompt.includes(L.skillsDir));
    assert.ok(prompt.includes(`\`${userDir}/work\``));
    assert.ok(prompt.includes(`\`${userDir}/memory\``));
    assert.ok(prompt.includes("other agents' old `memory/` and `scripts/` paths"));
    assert.ok(prompt.includes("request_file"));
    assert.ok(prompt.includes("organize loose files"));
    assert.ok(prompt.includes("the shared memory file, and user skills"));
    assert.ok(prompt.includes(`Only modify files inside \`${L.agentsDir}/main\`, \`${userDir}/work\`, \`${userDir}/memory\``));
});

test("dispatchAgentMigrationTasks: 남은 에이전트 작업이 없으면 보내지 않는다", (t) => {
    const userDir = path.join(makeTempDir(t), "user");
    const L = layoutOf(userDir);
    writeFile(userDir, "agents/main/memory.md", "# main\n");
    writeFile(userDir, "agents/main/work/note.md", "note\n");
    assert.deepEqual(dispatchAgentMigrationTasks({ userDir, agents: [{ id: "main", uuid: "u-main" }] }), { dispatched: [] });
    assert.deepEqual(getRunningAgentMigrationIds(userDir), []);
    assert.deepEqual(getAgentMigrationErrors(userDir), []);
    assert.equal(L.agentsDir !== "", true);
});
