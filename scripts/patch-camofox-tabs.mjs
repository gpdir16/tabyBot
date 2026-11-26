// Docker 이미지 빌드 때 camofox-browser에 "GUI로 연 탭도 GET /tabs에 나오게" 하는 패치를 넣는다.
// 사용법: node patch-camofox-tabs.mjs <camofox-browser 설치 폴더>
//
// camofox 서버는 자기가 POST /tabs로 만든 탭만 탭 레지스트리에 넣는다. 사용자가 브라우저 화면에서
// Ctrl+T로 열거나 링크 팝업으로 연 탭은 Playwright 컨텍스트의 pages()에는 있지만 레지스트리에 없어서
// API 목록, 탭 닫기, 클릭 같은 도구가 그 탭을 보지 못한다. 이 패치는 GET /tabs가 목록을 만들기 전에
// 컨텍스트의 페이지를 훑어 레지스트리에 넣고, 닫힌 탭은 정리하게 한다.
//
// camofox-browser 버전이 CAMOFOX_VERSION으로 고정돼 있으므로 고정된 버전의 코드 모양만 확인한다.
// 모양이 다르면 조용히 넘어가지 않고 빌드를 멈춘다.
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
    "for (const [, session] of sessionsForUser) {",
    'const session_1 = require("../services/session");',
];

// 세션 서비스에 넣는 함수. CommonJS 빌드라 require로 가져온 모듈과 모듈 안의 함수를 그대로 쓴다.
const ADOPT_FN = `
// ${MARKER}(Ctrl+T, 링크 팝업)은 서버 탭 레지스트리에 없어서 API에 보이지 않는다.
// 컨텍스트의 실제 페이지를 훑어 등록하고, 닫힌 탭은 레지스트리와 인덱스에서 지운다.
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

// 1) 세션 서비스: GUI 탭을 받아들이는 함수와 export.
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

// 2) GET /tabs: 목록을 만들기 전에 컨텍스트의 페이지를 레지스트리에 맞춘다.
let core = read(coreFile);
expectAll("core.js", core, CORE_EXPECTED);
const target = ["        for (const [, session] of sessionsForUser) {", "        for (const [sessionMapKey, session] of sessionsForUser) {"];
if (core.includes(target[1])) {
    console.log("patch-camofox-tabs: core.js already patched");
} else {
    core = core.replace(
        target[0],
        `        for (const [sessionMapKey, session] of sessionsForUser) {\n            await (0, session_1.adoptGuiTabs)(sessionMapKey, session);`,
    );
    fs.writeFileSync(coreFile, core);
    console.log("patch-camofox-tabs: core.js patched");
}
