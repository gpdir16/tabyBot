// HTTP API 표면(메서드 + 경로)을 고정하는 계약 테스트.
// 서버를 띄우지 않고 라우터 대역에 등록 호출만 기록하므로 파일 시스템이나 사용자 데이터를 건드리지 않는다.
import assert from "node:assert/strict";
import test from "node:test";
import { registerAccountRoutes } from "../../codes/lib/web/routes/account.js";
import { registerAgentsRoutes } from "../../codes/lib/web/routes/agents.js";
import { registerChatRoutes } from "../../codes/lib/web/routes/chat.js";
import { registerLibraryRoutes } from "../../codes/lib/web/routes/library.js";
import { registerSecretsRoutes } from "../../codes/lib/web/routes/secrets.js";
import { registerSettingsRoutes } from "../../codes/lib/web/routes/settings.js";
import { registerStorageRoutes } from "../../codes/lib/web/routes/storage.js";
import { registerTodosRoutes } from "../../codes/lib/web/routes/todos.js";

// registerXxxRoutes(router)가 router.add로 넘긴 호출을 그대로 모은다.
function registerInto(register) {
    const routes = [];
    register({
        add: (method, pattern, handler) => routes.push({ method, pattern, handler }),
    });
    return routes;
}

function signaturesOf(routes) {
    return routes.map((route) => `${route.method} ${route.pattern}`);
}

function handlersOf(routes) {
    return routes.map((route) => route.handler);
}

// 소스(codes/lib/web/routes/*.js)의 router.add 호출 순서를 그대로 옮긴 목록이다.
const ACCOUNT_ROUTES = [
    "GET /api/bootstrap",
    "GET /api/account/state",
    "POST /api/account/setup",
    "POST /api/account/login",
    "POST /api/account/login/2fa",
    "POST /api/account/logout",
    "POST /api/account/logout-all",
    "PUT /api/account",
    "POST /api/account/2fa/totp/start",
    "POST /api/account/2fa/totp/enable",
    "POST /api/account/2fa/totp/disable",
    "GET /api/auth/status",
    "GET /api/auth/claude/status",
    "POST /api/auth/claude/login/start",
    "POST /api/auth/claude/login/code",
    "POST /api/auth/claude/login/cancel",
    "POST /api/auth/:kind/start",
    "POST /api/auth/:kind/cancel",
];

const AGENTS_ROUTES = [
    "GET /api/agents",
    "POST /api/agents",
    "PATCH /api/agents/:id",
    "DELETE /api/agents/:id",
    "POST /api/groups",
    "PATCH /api/groups/:id",
    "DELETE /api/groups/:id",
    "POST /api/folders",
    "PATCH /api/folders/:id",
    "DELETE /api/folders/:id",
    "POST /api/folders/order",
    "GET /api/avatar-presets",
    "PUT /api/avatars/:key",
    "DELETE /api/avatars/:key",
    "GET /api/avatars/:key",
];

const CHAT_ROUTES = [
    "GET /api/conversations",
    "GET /api/conversations/:id",
    "GET /api/conversations/:id/activity",
    "GET /api/conversations/:id/turn/:index",
    "POST /api/conversations/:id/messages",
    "PATCH /api/conversations/:id/messages/:messageId",
    "DELETE /api/conversations/:id/messages/:messageId",
    "POST /api/conversations/:id/read",
    "POST /api/conversations/:id/stop",
    "GET /api/search/messages",
    "GET /api/asks",
    "POST /api/asks/:askId/answer",
    "GET /api/events",
    "GET /api/events/poll",
    "GET /api/notices",
    "POST /api/notices/read",
    "DELETE /api/notices",
    "POST /api/uploads",
    "GET /api/files/:id",
    "GET /api/push/config",
    "POST /api/push/subscribe",
    "POST /api/push/unsubscribe",
    "POST /api/push/presence",
    "POST /api/push/test",
];

const LIBRARY_ROUTES = [
    "GET /api/skills",
    "GET /api/skills/:name",
    "POST /api/skills",
    "PUT /api/skills/:name",
    "DELETE /api/skills/:name",
    "GET /api/mcp",
    "POST /api/mcp",
    "PUT /api/mcp/:name",
    "DELETE /api/mcp/:name",
];

const SECRETS_ROUTES = ["GET /api/secrets", "POST /api/secrets", "PUT /api/secrets/:id", "DELETE /api/secrets/:id"];

const SETTINGS_ROUTES = [
    "GET /api/settings",
    "PUT /api/settings",
    "POST /api/provider-profiles",
    "PUT /api/provider-profiles/:uid",
    "DELETE /api/provider-profiles/:uid",
    "POST /api/model-presets",
    "PUT /api/model-presets/:uid",
    "POST /api/model-presets/:uid/default",
    "DELETE /api/model-presets/:uid",
    "POST /api/sessions/compress-all",
    "POST /api/sessions/restart-all",
    "GET /api/providers/openrouter/endpoints",
    "POST /api/models/fetch",
];

const STORAGE_ROUTES = ["GET /api/storage/data", "POST /api/storage/clear"];

const TODOS_ROUTES = [
    "GET /api/todos",
    "POST /api/todos",
    "PATCH /api/todos/:todoId",
    "DELETE /api/todos/:todoId",
    "POST /api/todos/:todoId/complete",
    "POST /api/todos/:todoId/reopen",
    "POST /api/todos/suggestions/:id/approve",
    "POST /api/todos/suggestions/:id/reject",
    "POST /api/todos/:todoId/handoff/:agentId",
    "POST /api/todos/:todoId/unassign",
    "POST /api/todos/:todoId/run",
];

const MODULES = [
    { name: "account", register: registerAccountRoutes, expected: ACCOUNT_ROUTES },
    { name: "agents", register: registerAgentsRoutes, expected: AGENTS_ROUTES },
    { name: "chat", register: registerChatRoutes, expected: CHAT_ROUTES },
    { name: "library", register: registerLibraryRoutes, expected: LIBRARY_ROUTES },
    { name: "secrets", register: registerSecretsRoutes, expected: SECRETS_ROUTES },
    { name: "settings", register: registerSettingsRoutes, expected: SETTINGS_ROUTES },
    { name: "storage", register: registerStorageRoutes, expected: STORAGE_ROUTES },
    { name: "todos", register: registerTodosRoutes, expected: TODOS_ROUTES },
];

// ── 모듈별 계약 ─────────────────────────────────────────

test("characterization: account 라우트 계약", () => {
    assert.deepEqual(signaturesOf(registerInto(registerAccountRoutes)), ACCOUNT_ROUTES, "account 모듈의 라우트 목록이 바뀌었다");
});

test("characterization: agents 라우트 계약", () => {
    assert.deepEqual(signaturesOf(registerInto(registerAgentsRoutes)), AGENTS_ROUTES, "agents 모듈의 라우트 목록이 바뀌었다");
});

test("characterization: chat 라우트 계약", () => {
    assert.deepEqual(signaturesOf(registerInto(registerChatRoutes)), CHAT_ROUTES, "chat 모듈의 라우트 목록이 바뀌었다");
});

test("characterization: library 라우트 계약", () => {
    assert.deepEqual(signaturesOf(registerInto(registerLibraryRoutes)), LIBRARY_ROUTES, "library 모듈의 라우트 목록이 바뀌었다");
});

test("characterization: secrets 라우트 계약", () => {
    assert.deepEqual(signaturesOf(registerInto(registerSecretsRoutes)), SECRETS_ROUTES, "secrets 모듈의 라우트 목록이 바뀌었다");
});

test("characterization: settings 라우트 계약", () => {
    assert.deepEqual(signaturesOf(registerInto(registerSettingsRoutes)), SETTINGS_ROUTES, "settings 모듈의 라우트 목록이 바뀌었다");
});

test("characterization: storage 라우트 계약", () => {
    assert.deepEqual(signaturesOf(registerInto(registerStorageRoutes)), STORAGE_ROUTES, "storage 모듈의 라우트 목록이 바뀌었다");
});

test("characterization: todos 라우트 계약", () => {
    assert.deepEqual(signaturesOf(registerInto(registerTodosRoutes)), TODOS_ROUTES, "todos 모듈의 라우트 목록이 바뀌었다");
});

// ── 핸들러 형태 ─────────────────────────────────────────

test("불변 조건: secrets 라우트의 핸들러는 모두 함수다", () => {
    const handlers = handlersOf(registerInto(registerSecretsRoutes));
    assert.equal(handlers.length, SECRETS_ROUTES.length);
    for (const [index, handler] of handlers.entries()) {
        assert.equal(typeof handler, "function", `${SECRETS_ROUTES[index]} 핸들러가 함수가 아니다`);
    }
});

test("불변 조건: storage 라우트의 핸들러는 모두 함수다", () => {
    const handlers = handlersOf(registerInto(registerStorageRoutes));
    assert.equal(handlers.length, STORAGE_ROUTES.length);
    for (const [index, handler] of handlers.entries()) {
        assert.equal(typeof handler, "function", `${STORAGE_ROUTES[index]} 핸들러가 함수가 아니다`);
    }
});

test("불변 조건: 8개 모듈의 모든 핸들러는 함수이고 경로는 /api/로 시작한다", () => {
    for (const { name, register } of MODULES) {
        for (const route of registerInto(register)) {
            assert.equal(typeof route.handler, "function", `${name}: ${route.method} ${route.pattern} 핸들러가 함수가 아니다`);
            assert.match(route.method, /^[A-Z]+$/, `${name}: 메서드가 대문자가 아니다 (${route.method})`);
            assert.ok(route.pattern.startsWith("/api/"), `${name}: /api/로 시작하지 않는 경로 (${route.pattern})`);
        }
    }
});

test("불변 조건: 8개 모듈을 모두 등록해도 METHOD와 경로 조합은 겹치지 않는다", () => {
    const all = MODULES.flatMap(({ register }) => signaturesOf(registerInto(register)));
    const seen = new Set();
    const duplicates = new Set();
    for (const signature of all) {
        if (seen.has(signature)) duplicates.add(signature);
        seen.add(signature);
    }
    assert.deepEqual([...duplicates], [], `중복 등록된 라우트: ${[...duplicates].join(", ")}`);
    // 모듈별 목록을 모두 합친 수와 실제 등록 수가 같아야 한다(누락도 중복도 없다).
    assert.equal(
        all.length,
        MODULES.reduce((sum, { expected }) => sum + expected.length, 0),
    );
});
