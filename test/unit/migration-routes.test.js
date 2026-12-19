import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { registerMigrationRoutes } from "../../codes/lib/web/routes/migration.js";
import { layoutOf } from "../../codes/lib/migration/layout.js";
import { makeTempDir, writeFile, writeJson } from "../helpers/fs-fixture.js";

function setup(userDir, onApplied, { getErrors = () => [], getConfigIssue = () => null } = {}) {
    const routes = new Map();
    const router = {
        add(method, routePath, handler) {
            routes.set(`${method} ${routePath}`, handler);
        },
    };
    registerMigrationRoutes(router, { onApplied, userDir, getErrors, getConfigIssue });
    let response = null;
    const ctx = {
        json200(body) {
            response = { status: 200, body };
            return response;
        },
        sendJson(status, body) {
            response = { status, body };
            return response;
        },
    };
    const call = async (method, routePath) => {
        response = null;
        await routes.get(`${method} ${routePath}`)(ctx);
        return response;
    };
    return {
        get: () => call("GET", "/api/migration/state"),
        apply: () => call("POST", "/api/migration/apply"),
    };
}

function legacyUser(t) {
    const userDir = path.join(makeTempDir(t), "user");
    writeJson(userDir, "config.json", { language: "en", provider: { id: "default", model: "" } });
    writeJson(userDir, "agents.json", { agents: [{ id: "main", uuid: "u-main", name: "tabyBot" }], folders: [] });
    writeJson(userDir, "groups.json", { groups: [] });
    writeJson(userDir, "mcp.json", { servers: [] });
    writeJson(userDir, "agents/main/todos.json", { items: [{ id: "i1", title: "legacy" }] });
    writeFile(userDir, "agents/main/memory.md", "# main\n");
    writeFile(userDir, "skills/demo/SKILL.md", "demo\n");
    return userDir;
}

test("migration routes: 레거시 상태를 보고하고 적용 뒤 onApplied를 부른다", async (t) => {
    const userDir = legacyUser(t);
    let applied = 0;
    const api = setup(userDir, () => {
        applied += 1;
    });

    const before = await api.get();
    assert.equal(before.status, 200);
    assert.equal(before.body.needsMigration, true);
    assert.equal(before.body.system.includes("todos.json"), true);
    assert.deepEqual(before.body.agents, [{ agentId: "main", entries: ["main/work"] }]);
    assert.deepEqual(before.body.errors, []);

    const appliedResponse = await api.apply();
    assert.equal(appliedResponse.status, 200);
    assert.equal(appliedResponse.body.ok, true);
    assert.equal(appliedResponse.body.needsMigration, false);
    assert.equal(applied, 1);
    const L = layoutOf(userDir);
    assert.equal(JSON.parse(fs.readFileSync(L.todosJson, "utf8")).items[0].title, "legacy");

    const after = await api.get();
    assert.equal(after.body.needsMigration, false);
    const already = await api.apply();
    assert.deepEqual(already.body, { ok: true, already: true, needsMigration: false });
    assert.equal(applied, 1);
});

test("migration routes: 적용 뒤 에이전트 작업 오류를 함께 돌려준다", async (t) => {
    const userDir = legacyUser(t);
    const errors = [{ agentId: "main", code: "agent_error", detail: "Connection error." }];
    const api = setup(userDir, undefined, { getErrors: () => errors });

    const response = await api.apply();
    assert.equal(response.status, 200);
    assert.deepEqual(response.body.errors, errors);

    const state = await api.get();
    assert.deepEqual(state.body.errors, errors);
});

test("migration routes: AI 설정 상태를 함께 돌려준다", async (t) => {
    const userDir = legacyUser(t);
    const api = setup(userDir, undefined, { getConfigIssue: () => "api_key_missing" });

    const state = await api.get();
    assert.equal(state.status, 200);
    assert.equal(state.body.configIssue, "api_key_missing");

    const response = await api.apply();
    assert.equal(response.status, 200);
    assert.equal(response.body.configIssue, "api_key_missing");
});

test("migration routes: 깨진 설정은 백업하고 새 설정으로 복구한다", async (t) => {
    const userDir = legacyUser(t);
    writeFile(userDir, "config.json", "{broken\n");
    const api = setup(userDir, undefined, { getConfigIssue: () => "model_missing" });
    const response = await api.apply();
    assert.equal(response.status, 200);
    assert.equal(response.body.ok, true);
    assert.equal(response.body.invalidSettings, true);
    assert.equal(response.body.needsMigration, false);
    assert.deepEqual(response.body.systemPending, []);
    assert.equal(response.body.configIssue, "model_missing");
    assert.equal(fs.readFileSync(path.join(response.body.backupRoot, "config.invalid.json"), "utf8"), "{broken\n");
    const L = layoutOf(userDir);
    assert.equal(fs.existsSync(L.settings), true);
    assert.equal(fs.existsSync(path.join(userDir, "config.json")), false);
});
