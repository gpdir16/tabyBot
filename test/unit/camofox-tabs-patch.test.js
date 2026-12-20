import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { makeTempDir, writeFile } from "../helpers/fs-fixture.js";

const SCRIPT = path.resolve("scripts/patch-camofox-tabs.mjs");
const SESSION_FIXTURE = [
    'const node_crypto_1 = __importDefault(require("node:crypto"));',
    'const tab_1 = require("./tab");',
    "function getSessionsForUser(userId) {",
    "function indexTab(tabId, sessionKey) {",
    "function unindexTab(tabId) {",
    "exports.indexTab = indexTab;",
    "",
].join("\n");
const CORE_FIXTURE = [
    'const express_1 = __importStar(require("express"));',
    'const errors_1 = require("../middleware/errors");',
    'const logging_1 = require("../middleware/logging");',
    'const auth_1 = require("../middleware/auth");',
    'const config_1 = require("../utils/config");',
    'const session_1 = require("../services/session");',
    "const CONFIG = (0, config_1.loadConfig)();",
    "",
    "router.get('/tabs', async (req, res) => {",
    "        for (const [, session] of sessionsForUser) {",
    "            void session;",
    "        }",
    "});",
    "exports.default = router;",
    "",
].join("\n");

function runPatch(root) {
    execFileSync(process.execPath, [SCRIPT, root], { encoding: "utf8" });
}

test("camofox 패치: adoptGuiTabs와 탭 활성화 경로를 넣고 두 번 실행해도 같다", (t) => {
    const root = makeTempDir(t);
    writeFile(root, "dist/src/services/session.js", SESSION_FIXTURE);
    writeFile(root, "dist/src/routes/core.js", CORE_FIXTURE);
    runPatch(root);
    const first = fs.readFileSync(path.join(root, "dist/src/routes/core.js"), "utf8");
    const session = fs.readFileSync(path.join(root, "dist/src/services/session.js"), "utf8");
    assert.match(first, /router\.post\('\/tabs\/:tabId\/activate'/, "탭 활성화 경로가 추가되지 않았다");
    assert.match(first, /await found\.tabState\.page\.bringToFront\(\)/, "탭을 앞으로 가져오는 호출이 없다");
    assert.match(first, /await \(0, session_1\.adoptGuiTabs\)\(sessionMapKey, session\);/, "GUI 탭 채택 호출이 빠져 있다");
    assert.match(session, /exports\.adoptGuiTabs = adoptGuiTabs;/, "adoptGuiTabs를 내보내지 않았다");
    runPatch(root);
    assert.equal(fs.readFileSync(path.join(root, "dist/src/routes/core.js"), "utf8"), first, "두 번째 패치가 코어 파일을 바꿨다");
    assert.equal(fs.readFileSync(path.join(root, "dist/src/services/session.js"), "utf8"), session, "두 번째 패치가 세션 파일을 바꿨다");
});
