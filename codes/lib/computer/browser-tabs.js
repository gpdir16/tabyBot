// 공유 브라우저 탭의 소유자 장부. 모든 에이전트가 같은 camofox 프로필(tabybot)을 함께 쓰므로
// 어떤 탭을 누가 열었는지는 camofox가 알려 주지 않는다. 탭을 열 때 여기에 적고 닫으면 지운다.
// 장부에 없는 탭(사람이 브라우저에서 직접 열었거나 앱을 다시 띄우기 전에 연 탭)은 사용자 탭으로 본다.
import fs from "node:fs";
import path from "node:path";
import { writeFileAtomic } from "../atomic-file.js";
import { USER_DIR } from "../paths.js";

// 사람이 연 탭의 소유자. 에이전트 탭은 "agent:<에이전트 id>"로 적는다.
export const USER_OWNER = "user";

const LEDGER_FILE = path.join(USER_DIR, "camofox", "tabs.json");
// 조작마다 파일을 쓰지 않도록 모아서 저장한다.
const SAVE_DELAY_MS = 400;

let ledger = null; // tabId -> { owner, openedAt, lastUsedAt }
let saveTimer = null;
let fileMtime = 0;

function normalizeOwner(owner) {
    const value = String(owner || "");
    return /^agent:[\w-]+$/.test(value) ? value : USER_OWNER;
}

function mtimeMs() {
    try {
        return fs.statSync(LEDGER_FILE).mtimeMs;
    } catch {
        return 0;
    }
}

function readFromDisk() {
    const map = new Map();
    try {
        const raw = JSON.parse(fs.readFileSync(LEDGER_FILE, "utf8"));
        const stored = raw && typeof raw === "object" && raw.tabs && typeof raw.tabs === "object" ? raw.tabs : {};
        for (const [tabId, entry] of Object.entries(stored)) {
            if (!entry || typeof entry !== "object") continue;
            map.set(String(tabId), {
                owner: normalizeOwner(entry.owner),
                openedAt: Math.max(0, Number(entry.openedAt) || 0),
                lastUsedAt: Math.max(0, Number(entry.lastUsedAt) || 0),
            });
        }
    } catch {
        // 장부가 없거나 깨졌으면 빈 장부로 시작한다. 다음에 탭을 열 때 다시 만든다.
    }
    return map;
}

function load() {
    if (!ledger) {
        ledger = readFromDisk();
        fileMtime = mtimeMs();
        return ledger;
    }
    // 다른 프로세스(테스트, CLI)가 장부를 고쳤으면 그 값을 받아온다. 이 프로세스가 아는 항목은 지우지 않고,
    // 닫힌 탭은 다음 reconcile에서 정리된다.
    const m = mtimeMs();
    if (m !== fileMtime) {
        for (const [tabId, entry] of readFromDisk()) ledger.set(tabId, entry);
        fileMtime = m;
    }
    return ledger;
}

export function flush() {
    if (!ledger) return;
    const sorted = [...ledger].sort(([a], [b]) => a.localeCompare(b));
    const body = { version: 1, tabs: Object.fromEntries(sorted) };
    try {
        writeFileAtomic(LEDGER_FILE, `${JSON.stringify(body, null, 2)}\n`);
        fileMtime = mtimeMs();
    } catch {
        // 장부는 소유자 표시용이라 저장하지 못해도 브라우징은 계속된다
    }
}

function saveSoon() {
    if (saveTimer) return;
    saveTimer = setTimeout(() => {
        saveTimer = null;
        flush();
    }, SAVE_DELAY_MS);
    saveTimer.unref?.();
}

// 탭을 닫는 일은 드물고, 프로세스가 곧 끝날 수 있으므로 바로 쓴다.
function saveNow() {
    if (saveTimer) {
        clearTimeout(saveTimer);
        saveTimer = null;
    }
    flush();
}

// 앱이 끝날 때 대기 중인 변경을 남기지 않는다. writeFileSync라 exit 핸들에서도 쓸 수 있다.
process.once("exit", flush);

// 에이전트 탭의 소유자 값.
export function agentOwner(agentId) {
    return agentId ? `agent:${agentId}` : USER_OWNER;
}

// 소유자 값에서 에이전트 id. 사용자 탭이면 "".
export function agentIdOf(owner) {
    const m = /^agent:(.+)$/.exec(normalizeOwner(owner));
    return m ? m[1] : "";
}

export function ownerOf(tabId) {
    return load().get(String(tabId))?.owner || USER_OWNER;
}

// 탭을 누가 열었는지 적는다. 이미 적힌 탭이면 소유자는 그대로 두고 시각만 올린다.
export function setOwner(tabId, owner, at = Date.now()) {
    const id = String(tabId || "");
    if (!id) return;
    const key = normalizeOwner(owner);
    const prev = load().get(id);
    if (prev) {
        prev.lastUsedAt = Math.max(prev.lastUsedAt, at);
        saveSoon();
        return;
    }
    load().set(id, { owner: key, openedAt: at, lastUsedAt: at });
    saveSoon();
}

// 도구가 탭을 쓴 시각. 소유자는 바꾸지 않는다(다른 사람 탭을 읽었다고 내 탭이 되지 않는다).
export function touch(tabId, at = Date.now()) {
    const entry = load().get(String(tabId || ""));
    if (!entry) {
        // 장부에 없던 탭을 도구로 읽었다. 앞으로의 기본 소유자를 사용자로 둔다.
        setOwner(tabId, USER_OWNER, at);
        return;
    }
    entry.lastUsedAt = Math.max(entry.lastUsedAt, at);
    saveSoon();
}

// 그 소유자가 마지막으로 쓴 탭. 없으면 "".
export function lastTabOf(owner) {
    const key = normalizeOwner(owner);
    let best = "";
    let bestAt = -1;
    for (const [tabId, entry] of load()) {
        if (entry.owner !== key || entry.lastUsedAt <= bestAt) continue;
        best = tabId;
        bestAt = entry.lastUsedAt;
    }
    return best;
}

export function entryOf(tabId) {
    return load().get(String(tabId || "")) || null;
}

export function forgetTab(tabId) {
    if (!load().delete(String(tabId || ""))) return;
    saveNow();
}

// 지금 열려 있는 탭 목록에 맞춘다. 닫힌 탭은 지우고, 장부에 없는 탭(사용자가 직접 연 탭)은 사용자 소유로 적는다.
export function reconcile(openTabIds, at = Date.now()) {
    const alive = new Set(openTabIds.map(String));
    let changed = false;
    for (const tabId of [...load().keys()]) {
        if (alive.has(tabId)) continue;
        load().delete(tabId);
        changed = true;
    }
    for (const tabId of alive) {
        if (load().has(tabId)) continue;
        load().set(tabId, { owner: USER_OWNER, openedAt: at, lastUsedAt: at });
        changed = true;
    }
    if (changed) saveSoon();
}

// 설정의 브라우저 데이터 관리에서 장부를 비울 때.
export function clear() {
    load().clear();
    saveNow();
}
