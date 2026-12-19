import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { detectLegacyLayout } from "../../codes/lib/migration/detect.js";
import { MigrationError, planSystemMigration, applySystemMigration } from "../../codes/lib/migration/migrate.js";
import { runMigration } from "../../codes/lib/migration/run.js";
import { layoutOf } from "../../codes/lib/migration/layout.js";
import { ensureUserDir } from "../../codes/lib/bootstrap.js";
import { defaultTimeZone } from "../../codes/lib/scheduling/time.js";
import { makeTempDir, readJson, writeFile, writeJson } from "../helpers/fs-fixture.js";

function exists(filePath) {
    try {
        fs.lstatSync(filePath);
        return true;
    } catch {
        return false;
    }
}

function legacyUser(t, { auth = true, secrets = true, groups = true, avatars = true, state = true } = {}) {
    const root = makeTempDir(t, "taby-migration-");
    const userDir = path.join(root, "user");
    fs.mkdirSync(userDir, { recursive: true });
    if (secrets) {
        writeFile(userDir, ".secret-key", `${"a".repeat(64)}\n`);
        writeJson(userDir, "secrets.json", { version: 2, secrets: { existing: { name: "x", data: "old" } } });
    }
    writeJson(userDir, "mcp.json", { servers: [] });
    writeJson(userDir, "agents.json", {
        agents: [
            { id: "main", uuid: "u-main", name: "tabyBot", persona: "" },
            { id: "stock", uuid: "u-stock", name: "stock", persona: "" },
        ],
    });
    if (groups) writeJson(userDir, "groups.json", { groups: [], fromLegacy: true });
    writeJson(userDir, "config.json", {
        provider: { id: "default", apiKey: "sk-legacy", model: "" },
        activeProviderProfile: "p1",
        providerProfiles: [{ uid: "p1", name: "Main", provider: { id: "default", apiKey: "sk-legacy" } }],
    });
    writeFile(userDir, "memory.md", "# Shared\n");
    writeFile(userDir, "memory/root-fact.md", "fact\n");
    writeFile(userDir, "work/root-script.py", "print(1)\n");
    writeFile(userDir, "session/a/sessions/s1.json", "{}\n");
    writeFile(
        userDir,
        "skills/demo/SKILL.md",
        `see ${userDir}/work/a.py and ${userDir}/memory/root-fact.md and ${userDir}/agents/stock/memory/bar.json and ${userDir}/uploads/pic.jpg and ${userDir}/camofox/profiles\n`,
    );
    writeFile(userDir, "temp/web-files/index.json", "{}\n");
    writeFile(userDir, "temp/web-files/store/abcd/file.txt", "upload\n");
    writeFile(userDir, "temp/cache.bin", "cache\n");
    writeFile(userDir, "uploads/pic.jpg", "pic\n");
    writeFile(userDir, "camofox/profiles/p.json", "{}\n");
    if (avatars) writeFile(userDir, "avatars/a.png", "png\n");
    writeFile(userDir, "dreams/DREAMS.md", "diary\n");
    writeFile(userDir, "dreams/backups/2026-12-15/memory.md", "old\n");
    writeJson(userDir, "notices.json", { notices: [] });
    writeJson(userDir, "todos.json", { items: [], suggestions: [] });
    if (state) {
        writeJson(userDir, "cache-keepalive.json", {});
        writeJson(userDir, "proactive-state.json", {});
        writeJson(userDir, "usage-log.json", { days: {} });
    }
    writeJson(userDir, "approved.json", { approved: {} });
    writeJson(userDir, "scheduling.json", { jobs: [] });
    if (auth) writeJson(userDir, "auth.json", { account: null, sessions: [] });
    writeJson(userDir, "web-push/vapid.json", { publicKey: "pub", privateKey: "priv" });
    writeFile(
        userDir,
        "web-push/subs/one.json",
        JSON.stringify({ endpoint: "https://push.test/1", keys: { p256dh: "p", auth: "a" }, deviceId: "dev1" }),
    );
    fs.mkdirSync(path.join(userDir, "skills"), { recursive: true });
    fs.symlinkSync(path.join(userDir, "skills"), path.join(userDir, ".agents"));

    writeFile(
        userDir,
        "agents/main/memory.md",
        `refs: ${userDir}/memory/root-fact.md ${userDir}/work/root-script.py ${userDir}/memory.md\nrelative agents/stock/memory/bar.json\n`,
    );
    writeFile(userDir, "agents/main/memory/foo.md", "topic\n");
    writeFile(userDir, "agents/main/scripts/run.py", "print(2)\n");
    writeJson(userDir, "agents/main/todos.json", { items: [], suggestions: [] });
    writeFile(userDir, "agents/stock/memory.md", "stock\n");
    writeFile(userDir, "agents/stock/memory/bar.json", "{}\n");
    return { root, userDir };
}

for (const [version, features] of [
    ["0.1.0", { auth: false, secrets: false, groups: false, avatars: false, state: false }],
    ["0.2.0", { auth: true, secrets: false, groups: false, avatars: false, state: false }],
    ["0.3.0", { auth: true, secrets: false, groups: false, avatars: false, state: false }],
    ["0.4.0", { auth: true, secrets: true, groups: false, avatars: false, state: true }],
    ["0.5.0", { auth: true, secrets: true, groups: false, avatars: false, state: true }],
    ["0.6.0", { auth: true, secrets: true, groups: true, avatars: true, state: true }],
    ["0.7.0", { auth: true, secrets: true, groups: true, avatars: true, state: true }],
    ["1.0.0", { auth: true, secrets: true, groups: true, avatars: true, state: true }],
]) {
    test(`runMigration: ${version} 레이아웃은 시스템 파일만 옮기고 에이전트 파일은 남긴다`, (t) => {
        const { userDir } = legacyUser(t, features);
        assert.equal(detectLegacyLayout(userDir).needsMigration, true);
        const before = readJson(userDir, "config.json");
        const skillBefore = fs.readFileSync(path.join(userDir, "skills/demo/SKILL.md"), "utf8");
        const mainMemoryBefore = fs.readFileSync(path.join(userDir, "agents/main/memory.md"), "utf8");

        const result = runMigration(userDir);

        assert.equal(result.ok, true);
        assert.equal(result.needsMigration, true);
        assert.deepEqual(result.systemPending, []);
        assert.equal(
            result.agentPending.some((task) => task.agentId === "main"),
            true,
        );
        assert.equal(
            result.agentPending.some((task) => task.agentId === "stock"),
            true,
        );
        const after = detectLegacyLayout(userDir);
        assert.equal(after.systemPending.length, 0);
        assert.equal(after.needsMigration, true);
        assert.equal(result.systemMoved.includes("config.json"), true);
        assert.equal(
            result.systemMoved.some((id) => id.startsWith("agents/") || id.startsWith("user/")),
            false,
        );

        const L = layoutOf(userDir);
        assert.equal(fs.readFileSync(L.settings, "utf8").includes("sk-legacy"), false);
        const settings = JSON.parse(fs.readFileSync(L.settings, "utf8"));
        const ref = settings.providerProfiles[0].provider.apiKeyRef;
        assert.match(ref, /^provider-[0-9a-f-]+$/);
        assert.equal("provider" in settings, false);
        assert.equal(settings.activeProviderProfile, "p1");
        assert.equal(settings.modelPresets[0].profile, "p1");
        assert.equal("apiKey" in settings.providerProfiles[0].provider, false);
        assert.equal("apiKey" in before.provider, true);
        assert.equal(fs.existsSync(path.join(userDir, "secrets.json")), false);
        assert.equal(fs.existsSync(path.join(userDir, ".secret-key")), false);
        const secretsStore = JSON.parse(fs.readFileSync(L.secretsJson, "utf8")).secrets;
        if (features.secrets) assert.equal(secretsStore.existing.data, "old");
        else assert.equal("existing" in secretsStore, false);
        assert.equal(secretsStore[ref].internal, true);
        assert.equal(Boolean(secretsStore[ref].iv && secretsStore[ref].tag && secretsStore[ref].data), true);
        assert.equal(JSON.stringify(secretsStore).includes("sk-legacy"), false);

        assert.equal(fs.readFileSync(L.sharedMemory, "utf8"), "# Shared\n");
        assert.equal(fs.existsSync(path.join(userDir, "memory.md")), false);
        assert.equal(fs.readFileSync(path.join(userDir, "memory/root-fact.md"), "utf8"), "fact\n");
        assert.equal(fs.readFileSync(path.join(userDir, "work/root-script.py"), "utf8"), "print(1)\n");
        assert.equal(fs.existsSync(path.join(L.agentsDir, "main/memory/foo.md")), true);
        assert.equal(fs.existsSync(path.join(L.agentsDir, "main/scripts/run.py")), true);
        assert.equal(fs.existsSync(path.join(L.agentsDir, "main/todos.json")), true);
        assert.equal(fs.existsSync(path.join(L.agentsDir, "stock/memory/bar.json")), true);
        assert.equal(fs.statSync(path.join(L.agentsDir, "main/work")).isDirectory(), true);
        assert.equal(fs.statSync(path.join(L.agentsDir, "stock/work")).isDirectory(), true);
        assert.equal(fs.readFileSync(path.join(L.agentsDir, "main/memory.md"), "utf8"), mainMemoryBefore);
        assert.equal(fs.readFileSync(path.join(userDir, "skills/demo/SKILL.md"), "utf8"), skillBefore);

        assert.equal(fs.existsSync(path.join(userDir, "temp")), false);
        assert.equal(fs.readFileSync(path.join(L.uploadsDir, "store/abcd/file.txt"), "utf8"), "upload\n");
        assert.equal(fs.readFileSync(path.join(L.tempDir, "cache.bin"), "utf8"), "cache\n");
        assert.equal(fs.readFileSync(path.join(L.sessionDir, "a/sessions/s1.json"), "utf8"), "{}\n");
        assert.equal(fs.readFileSync(path.join(L.camofoxDir, "profiles/p.json"), "utf8"), "{}\n");
        assert.equal(fs.existsSync(path.join(L.avatarsDir, "a.png")), features.avatars);
        assert.equal(fs.readFileSync(path.join(L.dreamsDir, "DREAMS.md"), "utf8"), "diary\n");
        assert.equal(fs.existsSync(path.join(L.dreamsDir, "backups")), false);
        assert.equal(fs.readFileSync(path.join(L.backupsDir, "2026-12-15/memory.md"), "utf8"), "old\n");
        assert.equal(fs.existsSync(L.noticesPath ?? path.join(L.stateDir, "notices.json")), true);
        assert.equal(exists(path.join(L.configDir, "groups.json")), true);
        assert.equal(Boolean(JSON.parse(fs.readFileSync(path.join(L.configDir, "groups.json"), "utf8")).fromLegacy), features.groups);
        assert.equal(exists(L.todosJson), true);
        assert.equal(exists(path.join(L.stateDir, "cache-keepalive.json")), features.state);
        assert.equal(exists(path.join(L.stateDir, "proactive-state.json")), features.state);
        assert.equal(exists(path.join(L.stateDir, "usage-log.json")), features.state);
        assert.equal(exists(L.webAuth), features.auth);
        assert.equal(exists(L.secretsJson), true);
        assert.equal(exists(L.webPush), true);
        const push = JSON.parse(fs.readFileSync(L.webPush, "utf8"));
        assert.equal(push.version, 1);
        assert.deepEqual(push.vapid, { publicKey: "pub", privateKey: "priv" });
        assert.equal(push.subscriptions.length, 1);
        assert.equal(push.subscriptions[0].endpoint, "https://push.test/1");
        assert.equal(push.subscriptions[0].deviceId, "dev1");
        assert.equal((fs.statSync(L.webPush).mode & 0o777).toString(8), "600");

        assert.equal(exists(result.backupRoot), true);
        assert.equal(exists(path.join(result.backupRoot, "uploads")), true);
        assert.equal(exists(path.join(result.backupRoot, ".agents")), true);
        assert.equal(exists(path.join(result.backupRoot, "web-push")), true);
        assert.equal(exists(path.join(L.stateDir, "migration-log.json")), true);
        assert.equal(exists(path.join(userDir, "system/uploads/index.json")), true);
        assert.equal(fs.readFileSync(path.join(L.uploadsDir, "index.json"), "utf8"), "{}\n");
        assert.equal(fs.lstatSync(path.join(result.backupRoot, ".agents")).isSymbolicLink(), true);
    });
}

test("runMigration: 구버전 에이전트별 todos.json을 통합 저장소로 옮긴다", (t) => {
    const { userDir } = legacyUser(t);
    fs.unlinkSync(path.join(userDir, "todos.json"));
    writeJson(userDir, "agents/main/todos.json", {
        items: [
            { id: "i1", title: "Buy milk", status: "open", kind: "cron", cron: "0 9 * * *", lane: "agent", prompt: "go" },
            { id: "i2", title: "Done item", status: "done", kind: "none", lane: "user", createdBy: "user" },
        ],
        suggestions: [],
    });
    writeJson(userDir, "agents/stock/todos.json", {
        items: [
            { id: "i1", title: "duplicate id" },
            { id: "s1", lane: "suggestion", suggestionKind: "edit", targetId: "i1", title: "Change it", reason: "because", createdBy: "agent" },
        ],
    });

    const detection = detectLegacyLayout(userDir);
    assert.equal(detection.systemPending.includes("todos.json"), true);
    const result = runMigration(userDir);
    const L = layoutOf(userDir);
    const store = JSON.parse(fs.readFileSync(L.todosJson, "utf8"));
    assert.equal(store.items.length, 2);
    assert.equal(store.items[0].id, "i1");
    assert.equal(store.items[0].title, "Buy milk");
    assert.equal(store.items[0].assigneeId, "main");
    assert.equal(store.items[0].timezone, defaultTimeZone());
    assert.equal(store.items[1].status, "done");
    assert.equal(store.suggestions.length, 1);
    assert.equal(store.suggestions[0].id, "s1");
    assert.equal(store.suggestions[0].agentId, "stock");
    assert.equal(store.suggestions[0].kind, "edit");
    assert.equal(fs.existsSync(path.join(L.agentsDir, "main/work/todos.json")), false);
    assert.equal(fs.existsSync(path.join(L.agentsDir, "stock/work/todos.json")), false);
    assert.equal(fs.existsSync(path.join(result.backupRoot, "legacy-todos/main.json")), true);
    assert.equal(fs.existsSync(path.join(result.backupRoot, "legacy-todos/stock.json")), true);
    assert.equal(detectLegacyLayout(userDir).needsMigration, true);
    assert.equal(detectLegacyLayout(userDir).systemPending.includes("todos.json"), false);
});

test("ensureUserDir: 레거시 구조는 마이그레이션 대기로 돌려주고 손대지 않는다", (t) => {
    const { userDir } = legacyUser(t);
    const result = ensureUserDir(userDir);
    assert.equal(result.mode, "migration");
    assert.equal(result.detection.needsMigration, true);
    assert.equal(fs.existsSync(path.join(userDir, "system")), false);
    assert.equal(fs.existsSync(path.join(userDir, "config.json")), true);
});

test("ensureUserDir: 새 구조는 빠진 스캐폴드만 채운다", (t) => {
    const root = makeTempDir(t);
    const userDir = path.join(root, "user");
    const deps = { listAgents: () => [{ id: "main" }] };
    const result = ensureUserDir(userDir, deps);
    assert.equal(result.mode, "ready");
    const L = layoutOf(userDir);
    for (const dir of [
        L.agentsDir,
        L.skillsDir,
        L.configDir,
        L.secretsDir,
        L.stateDir,
        path.dirname(L.todosJson),
        L.sessionDir,
        L.uploadsDir,
        L.dreamsDir,
        L.backupsDir,
        L.camofoxDir,
        L.avatarsDir,
        L.tempDir,
        L.trashDir,
    ]) {
        assert.equal(fs.statSync(dir).isDirectory(), true, dir);
    }
    assert.equal(fs.existsSync(path.join(L.uploadsDir, "store")), true);
    assert.equal(fs.readFileSync(L.sharedMemory, "utf8").startsWith("# Memory"), true);
    assert.equal(JSON.parse(fs.readFileSync(L.settings, "utf8")).activeProviderProfile, "initial");
    assert.equal(JSON.parse(fs.readFileSync(L.settings, "utf8")).providerProfiles[0].provider.id, "default");
    assert.deepEqual(JSON.parse(fs.readFileSync(L.mcpJson, "utf8")), { servers: [] });
    assert.deepEqual(JSON.parse(fs.readFileSync(L.groupsJson, "utf8")), { groups: [] });
    assert.deepEqual(JSON.parse(fs.readFileSync(L.todosJson, "utf8")), { items: [], suggestions: [] });
    assert.equal(fs.readFileSync(path.join(L.uploadsDir, "index.json"), "utf8"), "{}\n");
    assert.equal(fs.readFileSync(path.join(L.agentsDir, "main/memory.md"), "utf8"), "# main memory\n\n");
    assert.equal(fs.statSync(path.join(L.agentsDir, "main/work")).isDirectory(), true);

    writeFile(userDir, "system/config/settings.json", '{"keep":true}\n');
    writeFile(userDir, "agents/main/work/note.md", "note\n");
    ensureUserDir(userDir, { listAgents: () => [] });
    assert.equal(fs.readFileSync(L.settings, "utf8"), '{"keep":true}\n');
    assert.equal(fs.readFileSync(path.join(L.agentsDir, "main/work/note.md"), "utf8"), "note\n");
    assert.equal(fs.existsSync(path.join(L.agentsDir, "main/memory.md")), true);
});

test("runMigration: 상위 provider만 있는 옛 설정을 프로필과 모델 프리셋으로 나눈다", (t) => {
    const root = makeTempDir(t, "taby-migration-");
    const userDir = path.join(root, "user");
    writeJson(userDir, "config.json", {
        language: "en",
        provider: { id: "default", apiKey: "sk-plain", model: "gpt-4o", openRouterProvider: "anthropic" },
        thinkingLevel: "high",
    });
    const result = runMigration(userDir);
    assert.equal(result.ok, true);
    const L = layoutOf(userDir);
    const settings = readJson(userDir, "system/config/settings.json");
    assert.equal("provider" in settings, false);
    assert.equal(settings.activeProviderProfile, "initial");
    assert.equal(settings.providerProfiles.length, 1);
    assert.equal(settings.providerProfiles[0].provider.id, "default");
    assert.match(settings.providerProfiles[0].provider.apiKeyRef, /^provider-[0-9a-f-]+$/);
    assert.equal("apiKey" in settings.providerProfiles[0].provider, false);
    assert.equal(settings.modelPresets[0].uid, "initial");
    assert.equal(settings.modelPresets[0].profile, "initial");
    assert.equal(settings.modelPresets[0].model, "gpt-4o");
    assert.equal(settings.modelPresets[0].openRouterPin, "anthropic");
    assert.equal(settings.defaultModelPreset, "initial");
    assert.equal(fs.readFileSync(L.settings, "utf8").includes("sk-plain"), false);
    const secrets = readJson(userDir, "system/secrets/secrets.json").secrets;
    assert.equal(secrets[settings.providerProfiles[0].provider.apiKeyRef].internal, true);
    assert.equal(JSON.stringify(secrets).includes("sk-plain"), false);
});

test("runMigration: 최상위 provider가 없어도 프로필에 있던 모델을 프리셋에 보존한다", (t) => {
    const root = makeTempDir(t, "taby-migration-");
    const userDir = path.join(root, "user");
    writeJson(userDir, "config.json", {
        language: "en",
        activeProviderProfile: "p1",
        providerProfiles: [{ uid: "p1", name: "Main", provider: { id: "default", model: "gpt-test", autoMode: false } }],
        thinkingLevel: "low",
    });
    assert.equal(runMigration(userDir).ok, true);
    const settings = readJson(userDir, "system/config/settings.json");
    assert.equal(settings.modelPresets[0].profile, "p1");
    assert.equal(settings.modelPresets[0].model, "gpt-test");
    assert.equal(settings.modelPresets[0].thinkingLevel, "low");
    assert.equal("model" in settings.providerProfiles[0].provider, false);
});

test("runMigration: 이미 새 구조면 아무것도 하지 않는다", (t) => {
    const root = makeTempDir(t);
    const userDir = path.join(root, "user");
    fs.mkdirSync(path.join(userDir, "agents"), { recursive: true });
    writeFile(userDir, "agents/memory.md", "# Memory\n");
    writeFile(userDir, "agents/main/memory.md", "# main\n");
    fs.mkdirSync(path.join(userDir, "agents/main/work"), { recursive: true });
    assert.equal(detectLegacyLayout(userDir).needsMigration, false);
    const result = runMigration(userDir);
    assert.deepEqual(result, { ok: true, already: true, needsMigration: false });
});

test("detectLegacyLayout: 에이전트 폴더에 memory.md와 work가 모두 있어야 완료로 본다", (t) => {
    const root = makeTempDir(t, "taby-migration-");
    const userDir = path.join(root, "user");
    fs.mkdirSync(path.join(userDir, "agents/main/work"), { recursive: true });
    writeFile(userDir, "agents/memory.md", "# Memory\n");
    writeFile(userDir, "agents/main/work/note.md", "note\n");
    assert.deepEqual(detectLegacyLayout(userDir).agentPending, [{ agentId: "main", entries: ["main/memory.md"] }]);
    writeFile(userDir, "agents/main/memory.md", "# main\n");
    assert.equal(detectLegacyLayout(userDir).needsMigration, false);
});

test("detectLegacyLayout: 빈 옛 폴더만 남은 상태는 마이그레이션 완료로 본다", (t) => {
    const root = makeTempDir(t, "taby-migration-");
    const userDir = path.join(root, "user");
    writeFile(userDir, "agents/memory.md", "# Memory\n");
    writeFile(userDir, "agents/main/memory.md", "# main\n");
    writeFile(userDir, "agents/main/work/note.md", "note\n");
    fs.mkdirSync(path.join(userDir, "agents/main/memory"), { recursive: true });
    fs.mkdirSync(path.join(userDir, "work"), { recursive: true });
    fs.mkdirSync(path.join(userDir, "memory"), { recursive: true });
    const detection = detectLegacyLayout(userDir);
    assert.equal(detection.needsMigration, false);
    assert.deepEqual(detection.agentPending, []);
    assert.deepEqual(detection.systemPending, []);
});

test("planSystemMigration: 대상 자리가 이미 있으면 충돌로 중단하고 원본을 남긴다", (t) => {
    const { userDir } = legacyUser(t);
    writeFile(userDir, "system/config/settings.json", "existing\n");
    assert.throws(
        () => planSystemMigration(userDir),
        (err) => err instanceof MigrationError && err.code === "migration_conflict",
    );
    assert.throws(() => runMigration(userDir), MigrationError);
    assert.equal(fs.existsSync(path.join(userDir, "config.json")), true);
    assert.equal(fs.readFileSync(path.join(userDir, "system/config/settings.json"), "utf8"), "existing\n");
    assert.equal(fs.existsSync(path.join(userDir, "agents/main/memory/foo.md")), true);
});

test("runMigration: 에이전트 작업 자리 충돌이 있어도 시스템 파일만 옮긴다", (t) => {
    const { userDir } = legacyUser(t);
    writeFile(userDir, "agents/main/work/foo.md", "already\n");
    const before = fs.readFileSync(path.join(userDir, "agents/main/work/foo.md"), "utf8");
    const result = runMigration(userDir);
    assert.equal(result.ok, true);
    assert.equal(result.needsMigration, true);
    assert.equal(fs.existsSync(path.join(userDir, "config.json")), false);
    assert.equal(fs.existsSync(path.join(userDir, "system/config/settings.json")), true);
    assert.equal(fs.existsSync(path.join(userDir, "agents/main/memory/foo.md")), true);
    assert.equal(fs.readFileSync(path.join(userDir, "agents/main/work/foo.md"), "utf8"), before);
});

test("runMigration: config.json이 깨져 있으면 백업하고 새 설정으로 진행한다", (t) => {
    const { userDir } = legacyUser(t);
    writeFile(userDir, "config.json", "{broken\n");
    const plan = planSystemMigration(userDir);
    assert.equal(plan.invalidSettings, true);
    assert.equal(
        plan.ops.some((op) => op.id === "config.json.invalid" && op.to === path.join(plan.backupRoot, "config.invalid.json")),
        true,
    );
    assert.equal(exists(path.join(userDir, "system")), false);
    assert.equal(fs.readFileSync(path.join(userDir, "config.json"), "utf8"), "{broken\n");

    const result = runMigration(userDir);
    assert.equal(result.ok, true);
    assert.equal(result.invalidSettings, true);
    assert.equal(fs.existsSync(path.join(userDir, "config.json")), false);
    assert.equal(fs.readFileSync(path.join(result.backupRoot, "config.invalid.json"), "utf8"), "{broken\n");
    assert.equal(fs.existsSync(path.join(userDir, "system/config/settings.json")), true);
    assert.deepEqual(detectLegacyLayout(userDir).systemPending, []);
});

test("runMigration: 깨진 config.json이 있어도 이미 고친 설정은 유지한다", (t) => {
    const { userDir } = legacyUser(t);
    writeFile(userDir, "system/config/settings.json", '{"language":"ko"}\n');
    writeFile(userDir, "config.json", "{broken\n");
    const result = runMigration(userDir);
    assert.equal(result.invalidSettings, true);
    assert.equal(fs.readFileSync(path.join(userDir, "system/config/settings.json"), "utf8"), '{"language":"ko"}\n');
    assert.equal(fs.readFileSync(path.join(result.backupRoot, "config.invalid.json"), "utf8"), "{broken\n");
});

test("applySystemMigration: web-push 파일 쓰기 실패 시 기존 디렉터리를 되돌린다", (t) => {
    const root = makeTempDir(t, "taby-migration-");
    const userDir = path.join(root, "user");
    writeJson(userDir, "web-push/vapid.json", { publicKey: "pub", privateKey: "priv" });
    writeFile(userDir, "system/secrets", "not a directory\n");
    const plan = planSystemMigration(userDir);
    assert.throws(
        () => applySystemMigration(userDir, plan),
        (err) => err instanceof MigrationError && err.code === "migration_failed",
    );
    assert.equal(fs.readFileSync(path.join(userDir, "web-push/vapid.json"), "utf8").includes("publicKey"), true);
});

test("planSystemMigration: 1차 이행으로 system/ 아래 옮겨진 상태 파일도 처리한다", (t) => {
    const { userDir } = legacyUser(t);
    const L = layoutOf(userDir);
    fs.mkdirSync(L.systemDir, { recursive: true });
    fs.renameSync(path.join(userDir, "usage-log.json"), path.join(L.systemDir, "usage-log.json"));
    fs.renameSync(path.join(userDir, "dreams"), L.dreamsDir);
    const detection = detectLegacyLayout(userDir);
    assert.equal(detection.systemPending.includes("usage-log.json"), true);
    assert.equal(detection.systemPending.includes("web-push"), true);
    assert.equal(detection.systemPending.includes("dreams/backups"), true);
    const result = runMigration(userDir);
    assert.equal(result.ok, true);
    assert.equal(fs.existsSync(path.join(L.stateDir, "usage-log.json")), true);
    assert.equal(fs.existsSync(L.webPush), true);
    assert.equal(fs.existsSync(L.backupsDir), true);
    assert.equal(fs.existsSync(path.join(L.dreamsDir, "backups")), false);
    assert.equal(fs.readFileSync(path.join(L.backupsDir, "2026-12-15/memory.md"), "utf8"), "old\n");
});
