import assert from "node:assert/strict";
import test from "node:test";
import { isMigrationEndpoint } from "../../codes/lib/web/server.js";

test("isMigrationEndpoint: 마이그레이션과 계정 경로만 허용한다", () => {
    for (const pathname of ["/api/account/state", "/api/account/login", "/api/account/setup", "/api/migration/state", "/api/migration/apply"]) {
        assert.equal(isMigrationEndpoint(pathname), true, pathname);
    }
    for (const pathname of ["/api/bootstrap", "/api/settings", "/api/agents", "/api/todos", "/api/files/1"]) {
        assert.equal(isMigrationEndpoint(pathname), false, pathname);
    }
});
