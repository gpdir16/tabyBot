// camofox-browser 버전은 CAMOFOX_VERSION으로 고정돼 있다. 고정된 버전의 코드 모양만 확인하고, 모양이 다르면 조용히 넘어가지 않고 빌드를 멈춘다.
import fs from "node:fs";
import path from "node:path";

const MARKER = "tabyBot: GUI로 연 탭";
const SESSION_FILE = ["dist", "src", "services", "session.js"];
const CORE_FILE = ["dist", "src", "routes", "core.js"];

const SESSION_EXPECTED = [
    'const node_crypto_1 = __importDefault(require("node:crypto"));',
    'const tab_1 = require("./tab");',
    "function getSessionsForUser(userId) {",
    "function indexTab(tabId, sessionKey) {",
    "function unindexTab(tabId) {",
    "exports.indexTab = indexTab;",
];

const CORE_EXPECTED = [
    "router.get('/tabs', async (req, res) => {",
    'const express_1 = __importStar(require("express"));',
    'const session_1 = require("../services/session");',
    'const errors_1 = require("../middleware/errors");',
    'const logging_1 = require("../middleware/logging");',
    'const auth_1 = require("../middleware/auth");',
    "const CONFIG = (0, config_1.loadConfig)();",
    "exports.default = router;",
];

const ACTIVATE_ROUTE = `
// tabyBot: 컴퓨터 화면에서 고른 탭을 앞으로 가져온다. Playwright bringToFront가 탭 선택과 창 활성화를 함께 한다.
router.post('/tabs/:tabId/activate', express_1.default.json({ limit: '64kb' }), async (req, res) => {
    const tabId = req.params.tabId;
    try {
        if (CONFIG.apiKey && !(0, auth_1.isAuthorizedWithApiKey)(req, CONFIG.apiKey)) {
            return res.status(403).json({ error: 'Forbidden' });
        }
        const userId = req.body?.userId;
        if (!userId)
            return res.status(400).json({ error: 'userId is required' });
        const found = (0, session_1.findTabById)(tabId, userId);
        if (!found)
            return res.status(404).json({ error: 'Tab not found' });
        await found.tabState.page.bringToFront();
        return res.json({ ok: true });
    }
    catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        (0, logging_1.log)('error', 'activate failed', { reqId: req.reqId, tabId, error: message });
        return res.status(500).json({ error: (0, errors_1.safeError)(err) });
    }
});
`;

const ADOPT_FN = `
// ${MARKER}(Ctrl+T, 링크 팝업)은 서버 탭 레지스트리에 없어서 API에 보이지 않는다.
async function adoptGuiTabs(sessionMapKey, session) {
    if (!session || !session.context || typeof session.context.pages !== "function") return;
    const known = new Set();
    for (const group of session.tabGroups.values()) {
        for (const [tabId, state] of [...group]) {
            const page = state && state.page;
            if (page && (typeof page.isClosed !== "function" || !page.isClosed())) {
                known.add(page);
                continue;
            }
            group.delete(tabId);
            unindexTab(tabId);
        }
    }
    let group = session.tabGroups.values().next().value;
    if (!group) {
        group = new Map();
        session.tabGroups.set("default", group);
    }
    for (const page of session.context.pages()) {
        if (!page || known.has(page) || page.__camofox_tabId) continue;
        if (typeof page.isClosed === "function" && page.isClosed()) continue;
        const tabId = node_crypto_1.default.randomUUID();
        // 동시에 두 번 목록을 만들어도 같은 페이지를 두 탭으로 등록하지 않게 먼저 표시한다.
        page.__camofox_tabId = tabId;
        let state;
        try {
            state = await (0, tab_1.createTabState)(page);
        } catch {
            delete page.__camofox_tabId;
            continue;
        }
        group.set(tabId, state);
        indexTab(tabId, sessionMapKey);
    }
}
`;

function fail(reason) {
    console.error(`patch-camofox-tabs: ${reason}`);
    process.exit(1);
}

function read(file) {
    try {
        return fs.readFileSync(file, "utf8");
    } catch (err) {
        fail(`cannot read ${file}: ${err.message}`);
    }
}

function expectAll(label, source, snippets) {
    const missing = snippets.filter((snippet) => !source.includes(snippet));
    if (missing.length) fail(`${label} changed, update this patch (missing: ${missing.join(" | ")})`);
}

const [root] = process.argv.slice(2);
if (!root) fail("usage: patch-camofox-tabs.mjs <camofox-browser dir>");

const sessionFile = path.join(root, ...SESSION_FILE);
const coreFile = path.join(root, ...CORE_FILE);

let session = read(sessionFile);
expectAll("session.js", session, SESSION_EXPECTED);
if (!session.includes("function adoptGuiTabs(")) {
    session = session.replace("function getSessionsForUser(userId) {", `${ADOPT_FN}function getSessionsForUser(userId) {`);
    session = session.replace("exports.indexTab = indexTab;", "exports.indexTab = indexTab;\nexports.adoptGuiTabs = adoptGuiTabs;");
    fs.writeFileSync(sessionFile, session);
    console.log("patch-camofox-tabs: session.js patched");
} else {
    console.log("patch-camofox-tabs: session.js already patched");
}

let core = read(coreFile);
expectAll("core.js", core, CORE_EXPECTED);
let coreChanged = false;
const adoptOld = "for (const [, session] of sessionsForUser) {";
const adoptNew = "for (const [sessionMapKey, session] of sessionsForUser) {";
if (core.includes(adoptNew)) {
    console.log("patch-camofox-tabs: session adopt already patched");
} else if (!core.includes(adoptOld)) {
    fail("core.js changed, update this patch (missing: for (const [, session] of sessionsForUser) {)");
} else {
    core = core.replace(
        `        ${adoptOld}`,
        `        for (const [sessionMapKey, session] of sessionsForUser) {\n            await (0, session_1.adoptGuiTabs)(sessionMapKey, session);`,
    );
    coreChanged = true;
}
if (core.includes("router.post('/tabs/:tabId/activate'")) {
    console.log("patch-camofox-tabs: activate route already patched");
} else {
    core = core.replace("exports.default = router;", `${ACTIVATE_ROUTE}\nexports.default = router;`);
    coreChanged = true;
}
if (coreChanged) {
    fs.writeFileSync(coreFile, core);
    console.log("patch-camofox-tabs: core.js patched");
}
