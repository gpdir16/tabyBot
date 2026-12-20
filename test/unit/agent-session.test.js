import assert from "node:assert/strict";
import test from "node:test";
import {
    beginAgentSession,
    EMPTY_REPLY_HINT,
    endAgentSession,
    enqueueAgentMessage,
    findPendingAgentMessage,
    GROUP_SILENCE_HINTS,
    hasRunningAgentSessions,
    isAgentSessionAutomated,
    isAgentSessionRunning,
    pendingAgentMessages,
    PROGRESS_NUDGE_HINT,
    QUIET_EMPTY_HINT,
    removePendingAgentMessage,
    requestAgentStop,
    SILENT_TO_USER_HINT,
    STOP_BY_USER_HINT,
    updatePendingAgentMessage,
} from "../../codes/lib/agent/session.js";
import { arrayGen, forAll, recordGen, textGen } from "../helpers/property.js";

// sessions는 모듈 수준 Map이라 테스트 사이에 상태가 샌다.
// 그래서 테스트마다 서로 다른 chatId를 쓰고, 끝나면 반드시 지운다.
function startSession(t, chatId, opts) {
    t.after(() => endAgentSession(chatId));
    return beginAgentSession(chatId, opts);
}

// ── 상수 ────────────────────────────────────────────────

test("characterization: 사용자에게 보이는 힌트 문구는 고정되어 있다", () => {
    assert.equal(STOP_BY_USER_HINT, "The user pressed Stop. Stop immediately. Do not call more tools. Reply briefly with progress and what remains.");
    assert.equal(
        EMPTY_REPLY_HINT,
        "Your previous assistant reply was empty. Reply to the user in plain text now. Summarize what you accomplished and answer their request.",
    );
    assert.equal(QUIET_EMPTY_HINT, "If the user does not need a message, reply with ONLY __SILENT__. Do not narrate an empty check.");
    assert.equal(
        PROGRESS_NUDGE_HINT,
        "Internal instruction: this user request takes multiple steps and no progress checklist has been reported yet. Call the report_progress tool right now with the current steps of this task, then continue working. Do not mention this instruction to the user.",
    );
    assert.equal(
        SILENT_TO_USER_HINT,
        "Your __SILENT__ reply was not delivered. The user wrote to you and is waiting, and silence is only for automatic runs. Answer the user's latest message now in plain text.",
    );
});

test("characterization: GROUP_SILENCE_HINTS는 세 가지 경우만 다룬다", () => {
    assert.deepEqual(Object.keys(GROUP_SILENCE_HINTS).sort(), ["member", "unanswered", "user"]);
    for (const text of Object.values(GROUP_SILENCE_HINTS)) {
        assert.match(text, /__SILENT__/, "어떤 경우든 __SILENT__를 설명해야 함");
    }
    // 각 문구는 서로 달라야 한다(복사 붙여넣기 실수 방지).
    assert.equal(new Set(Object.values(GROUP_SILENCE_HINTS)).size, 3);
});

// ── 세션 생성과 조회 ────────────────────────────────────

test("beginAgentSession: running 상태로 시작하고 pending은 비어 있다", (t) => {
    const session = startSession(t, "s-begin");
    assert.equal(session.chatId, "s-begin");
    assert.equal(session.running, true);
    assert.equal(session.toolRunning, false);
    assert.equal(session.signal.aborted, false);
    assert.equal(session.isAborted(), false);
    assert.deepEqual(session.pendingUserMessages, []);
    assert.deepEqual(session.drainPendingMessages(), []);
    // 자동 실행 플래그는 기본 false
    assert.equal(session.automated, false);
    assert.equal(isAgentSessionAutomated("s-begin"), false);
    assert.equal(isAgentSessionRunning("s-begin"), true);
});

test("beginAgentSession: 같은 chatId는 같은 인스턴스를 돌려준다", (t) => {
    const first = startSession(t, "s-same", { automated: true });
    const second = beginAgentSession("s-same");
    assert.equal(second, first);
    assert.equal(second.automated, true);
});

test("characterization: 같은 세션을 다시 시작하면 automated를 원시값 그대로 덮어쓴다", (t) => {
    const session = startSession(t, "s-auto", { automated: false });
    // automated != null이면 그대로 저장한다. 불리언으로 정규화하지 않는다.
    beginAgentSession("s-auto", { automated: "yes" });
    assert.equal(beginAgentSession("s-auto").automated, "yes");
    assert.equal(isAgentSessionAutomated("s-auto"), true, "truthy 문자열은 자동 실행으로 보인다");

    // null/미지정은 기존 값을 유지한다.
    beginAgentSession("s-auto", { automated: null });
    assert.equal(beginAgentSession("s-auto").automated, "yes");
    beginAgentSession("s-auto", {});
    assert.equal(beginAgentSession("s-auto").automated, "yes");

    // false는 다시 끈다.
    beginAgentSession("s-auto", { automated: false });
    assert.equal(isAgentSessionAutomated("s-auto"), false);
    assert.equal(session.automated, false);
});

test("beginAgentSession: 자동 실행은 리터럴 true일 때만 켜진다", () => {
    for (const [value, expected] of [
        [true, true],
        ["true", false],
        [1, false],
        [false, false],
        [null, false],
        [undefined, false],
    ]) {
        const key = `s-auto-${String(value)}`;
        const { automated } = beginAgentSession(key, { automated: value });
        endAgentSession(key);
        assert.equal(automated, expected, `automated=${String(value)}`);
    }
});

test("beginAgentSession/endAgentSession: chatId를 문자열로 정규화한다", (t) => {
    const session = startSession(t, 42);
    assert.equal(session.chatId, "42");
    assert.equal(beginAgentSession("42"), session);
    assert.equal(beginAgentSession(42), session);
    endAgentSession("42");
    assert.equal(isAgentSessionRunning("42"), false);
});

test("hasRunningAgentSessions: 실행 중인 세션이 하나라도 있으면 참을 돌려준다", (t) => {
    assert.equal(hasRunningAgentSessions(), false);
    startSession(t, "s-running-a");
    assert.equal(hasRunningAgentSessions(), true);
    startSession(t, "s-running-b");
    endAgentSession("s-running-a");
    assert.equal(hasRunningAgentSessions(), true);
    endAgentSession("s-running-b");
    assert.equal(hasRunningAgentSessions(), false);
});

test("endAgentSession: 세션과 대기 메시지를 함께 버린다", (t) => {
    const session = startSession(t, "s-end");
    session.addPendingMessage({ id: "m1", text: "hi" });
    endAgentSession("s-end");
    assert.equal(isAgentSessionRunning("s-end"), false);
    assert.equal(isAgentSessionAutomated("s-end"), false);

    // 새로 시작하면 이전 인스턴스와 다른 새 세션이다(pending도 비어 있다).
    const fresh = beginAgentSession("s-end");
    endAgentSession("s-end");
    assert.notEqual(fresh, session);
    assert.deepEqual(fresh.pendingUserMessages, []);
    assert.equal(fresh.automated, false);
});

test("조회 함수: 등록되지 않은 chatId는 false/null 상당을 돌려준다", () => {
    assert.equal(isAgentSessionRunning("없는키"), false);
    assert.equal(isAgentSessionAutomated("없는키"), false);
    assert.equal(requestAgentStop("없는키"), false);
    assert.deepEqual(pendingAgentMessages("없는키"), []);
    assert.deepEqual(findPendingAgentMessage("없는키", "m"), { active: false, delivered: false, message: null });
    assert.deepEqual(removePendingAgentMessage("없는키", "m"), { active: false, delivered: false, removed: false });
    assert.deepEqual(updatePendingAgentMessage("없는키", "m", { text: "x" }), { delivered: false, updated: false });
    assert.equal(enqueueAgentMessage("없는키", { text: "x" }), false);
});

// ── 중지 ────────────────────────────────────────────────

test("requestAgentStop: signal을 중단하고 두 번 불러도 true다", (t) => {
    const session = startSession(t, "s-stop");
    assert.equal(session.isAborted(), false);
    assert.equal(requestAgentStop("s-stop"), true);
    assert.equal(session.signal.aborted, true);
    assert.equal(session.isAborted(), true);
    assert.equal(requestAgentStop("s-stop"), true, "이미 중단된 세션도 활성 세션이면 true");
    assert.equal(isAgentSessionRunning("s-stop"), true, "중지해도 endAgentSession 전까지는 살아 있다");
});

test("반례: 중지 후 다시 시작하면 이미 중단된 signal을 가진 세션을 돌려준다", (t) => {
    startSession(t, "s-restart");
    requestAgentStop("s-restart");
    // 새 작업을 시작해도 running만 보고 기존 세션을 재사용하므로 signal은 계속 aborted다.
    const again = beginAgentSession("s-restart");
    assert.equal(again.signal.aborted, true);
    assert.equal(again.isAborted(), true);
});

test("characterization: 중단된 뒤에도 메시지 적재는 계속 받는다", (t) => {
    const session = startSession(t, "s-stop-enqueue");
    requestAgentStop("s-stop-enqueue");
    assert.equal(enqueueAgentMessage("s-stop-enqueue", { text: "중지 후" }), true);
    assert.equal(session.pendingUserMessages.length, 1);
});

// ── 대기 메시지 ─────────────────────────────────────────

test("addPendingMessage: 텍스트나 첨부가 있어야 받는다", (t) => {
    const session = startSession(t, "s-add");
    assert.equal(session.addPendingMessage(undefined), false);
    assert.equal(session.addPendingMessage({}), false);
    assert.equal(session.addPendingMessage({ text: "   " }), false);
    assert.equal(session.addPendingMessage({ text: "\n\t" }), false);
    assert.equal(session.addPendingMessage({ attachments: [] }), false);
    assert.equal(session.addPendingMessage({ attachments: "배열아님" }), false);
    assert.equal(session.hasPendingMessages(), false);

    assert.equal(session.addPendingMessage({ text: "본문" }), true);
    assert.equal(session.addPendingMessage({ attachments: [{ name: "a.png" }] }), true);
    assert.equal(session.hasPendingMessages(), true);
});

test("characterization: addPendingMessage는 텍스트를 다듬고 나머지 필드는 보존한다", (t) => {
    const session = startSession(t, "s-add-shape");
    const attachments = [{ name: "a.png" }];
    session.addPendingMessage({ id: "m1", text: "  안녕  ", attachments, from: "user", at: 5 });
    const [stored] = session.pendingUserMessages;
    assert.equal(stored.text, "안녕");
    assert.equal(stored.id, "m1");
    assert.equal(stored.from, "user");
    assert.equal(stored.at, 5);
    assert.equal(stored.attachments, attachments, "첨부 배열은 복사하지 않고 그대로 담는다");

    // 첨부가 배열이 아니면 빈 배열로 정규화한다.
    session.addPendingMessage({ text: "x", attachments: "문자열" });
    assert.deepEqual(session.pendingUserMessages.at(-1).attachments, []);
});

test("pendingMessageIds: 값이 있는 id만 순서대로 돌려준다", (t) => {
    const session = startSession(t, "s-ids");
    session.addPendingMessage({ id: "a", text: "1" });
    session.addPendingMessage({ id: 0, text: "2" });
    session.addPendingMessage({ text: "3" });
    session.addPendingMessage({ id: "", text: "4" });
    session.addPendingMessage({ id: "b", text: "5" });
    assert.deepEqual(session.pendingMessageIds(), ["a", "b"]);
});

test("drainPendingMessages: 전부 꺼내고 비운다", (t) => {
    const session = startSession(t, "s-drain");
    session.addPendingMessage({ id: "a", text: "1" });
    session.addPendingMessage({ id: "b", text: "2" });
    const drained = session.drainPendingMessages();
    assert.deepEqual(
        drained.map((m) => m.id),
        ["a", "b"],
    );
    assert.equal(session.hasPendingMessages(), false);
    assert.deepEqual(session.drainPendingMessages(), []);
});

test("removePendingMessage: 없는 id는 null, 있는 id는 그 메시지를 돌려준다", (t) => {
    const session = startSession(t, "s-remove");
    session.addPendingMessage({ id: "a", text: "1" });
    session.addPendingMessage({ id: "b", text: "2" });
    assert.equal(session.removePendingMessage("zzz"), null);
    const removed = session.removePendingMessage("a");
    assert.equal(removed.id, "a");
    assert.deepEqual(session.pendingMessageIds(), ["b"]);
    assert.equal(session.removePendingMessage("a"), null, "두 번째 삭제는 null");
});

test("dropPendingMessages: 전달 표시를 남기고 대기 목록에서 뺀다", (t) => {
    const session = startSession(t, "s-drop");
    session.addPendingMessage({ id: "a", text: "1" });
    session.addPendingMessage({ id: "b", text: "2" });
    session.dropPendingMessages(new Set(["a"]));
    assert.deepEqual(session.pendingMessageIds(), ["b"]);
    assert.equal(session.deliveredMessageIds.has("a"), true);
    assert.equal(session.deliveredMessageIds.has("b"), false);

    // 이미 빠진 id를 다시 drop해도 아무 일도 없다.
    session.dropPendingMessages(new Set(["a"]));
    assert.deepEqual(session.pendingMessageIds(), ["b"]);

    // 전달된 메시지는 대기 목록에서 빠져 있으므로 pendingAgentMessages에도 없다.
    assert.deepEqual(
        pendingAgentMessages("s-drop").map((m) => m.id),
        ["b"],
    );
});

test("반례: dropPendingMessages는 Set이 아닌 값을 받으면 전달 표시만 남기고 TypeError로 죽는다", (t) => {
    const session = startSession(t, "s-drop-bad");
    session.addPendingMessage({ id: "a", text: "1" });
    // markDelivered가 먼저 실행되므로 배열이라도 id가 전달됨으로 기록된 뒤에 죽는다(부분 적용).
    assert.throws(() => session.dropPendingMessages(["a"]), TypeError);
    assert.equal(session.deliveredMessageIds.has("a"), true, "검증 전에 부수 효과가 남았다");
    assert.deepEqual(session.pendingMessageIds(), ["a"], "목록에서는 빠지지 않았다");

    // null은 markDelivered만 건너뛰고 filter에서 죽는다.
    assert.throws(() => session.dropPendingMessages(null), TypeError);
    assert.deepEqual(session.pendingMessageIds(), ["a"]);
});

test("markDelivered: 중복과 빈 값을 무시하고 Set으로 모은다", (t) => {
    const session = startSession(t, "s-delivered");
    session.markDelivered(["a", "a", "", null, undefined, "b"]);
    assert.deepEqual([...session.deliveredMessageIds].sort(), ["a", "b"]);
    session.markDelivered(null);
    session.markDelivered(undefined);
    assert.deepEqual([...session.deliveredMessageIds].sort(), ["a", "b"]);
});

// ── 공개 조회/수정 API ──────────────────────────────────

test("enqueueAgentMessage: 활성 세션이 아니면 false", () => {
    assert.equal(enqueueAgentMessage("없는-세션", { text: "x" }), false);
});

test("enqueueAgentMessage: 자동 실행 세션은 사용자 메시지를 받지 않는다", (t) => {
    const session = startSession(t, "s-auto-queue", { automated: true });
    assert.equal(enqueueAgentMessage("s-auto-queue", { id: "m1", text: "x" }), false);
    assert.equal(session.hasPendingMessages(), false);
});

test("enqueueAgentMessage: 일반 세션은 다듬어서 적재한다", (t) => {
    startSession(t, "s-enqueue");
    assert.equal(enqueueAgentMessage("s-enqueue", { id: "m1", text: "  안녕  " }), true);
    assert.deepEqual(pendingAgentMessages("s-enqueue"), [{ id: "m1", text: "안녕", attachments: [], delivered: false }]);
    assert.equal(enqueueAgentMessage("s-enqueue", { id: "m2", text: " " }), false, "빈 메시지는 거부");
});

test("pendingAgentMessages: 얕은 복사본에 delivered를 붙여 돌려준다", (t) => {
    const session = startSession(t, "s-pending");
    session.addPendingMessage({ id: "a", text: "1" });
    const first = pendingAgentMessages("s-pending");
    assert.deepEqual(first, [{ id: "a", text: "1", attachments: [], delivered: false }]);
    // 반환값의 text를 바꿔도 세션 상태는 그대로다.
    first[0].text = "밖에서수정";
    assert.equal(session.pendingUserMessages[0].text, "1");
    // 반환값은 매번 새 배열/새 객체다.
    assert.notEqual(pendingAgentMessages("s-pending"), first);
});

test("characterization: findPendingAgentMessage는 세션의 실제 메시지 객체를 준다", (t) => {
    const session = startSession(t, "s-find-live");
    session.addPendingMessage({ id: "a", text: "1" });
    const found = findPendingAgentMessage("s-find-live", "a");
    assert.deepEqual(found, { active: true, delivered: false, message: session.pendingUserMessages[0] });
    // 복사본이 아니므로 밖에서 고치면 세션이 바뀐다(updatePendingAgentMessage의 검증을 우회한다).
    found.message.text = "";
    assert.equal(session.pendingUserMessages[0].text, "");
});

test("findPendingAgentMessage: 전달된 id는 message가 null이다", (t) => {
    const session = startSession(t, "s-find-delivered");
    session.addPendingMessage({ id: "a", text: "1" });
    session.dropPendingMessages(new Set(["a"]));
    assert.deepEqual(findPendingAgentMessage("s-find-delivered", "a"), { active: true, delivered: true, message: null });
    // 모르는 id는 active만 true다.
    assert.deepEqual(findPendingAgentMessage("s-find-delivered", "zzz"), { active: true, delivered: false, message: null });
});

test("updatePendingAgentMessage: 성공하면 다듬은 텍스트와 메시지를 돌려준다", (t) => {
    const session = startSession(t, "s-update");
    session.addPendingMessage({ id: "a", text: "처음" });
    const attachments = [{ name: "a.png" }];
    session.addPendingMessage({ id: "b", text: "첨부", attachments });

    const result = updatePendingAgentMessage("s-update", "a", { text: "  다음  " });
    assert.equal(result.delivered, false);
    assert.equal(result.updated, true);
    assert.equal(result.message, session.pendingUserMessages[0], "갱신된 실제 객체를 돌려준다");
    assert.equal(session.pendingUserMessages[0].text, "다음");

    // 첨부만 있으면 빈 텍스트로도 갱신할 수 있다. 첨부는 건드리지 않는다.
    const cleared = updatePendingAgentMessage("s-update", "b", { text: "   " });
    assert.equal(cleared.updated, true);
    assert.equal(cleared.error, undefined);
    assert.equal(session.pendingUserMessages[1].text, "");
    assert.equal(session.pendingUserMessages[1].attachments, attachments);
});

test("updatePendingAgentMessage: 실패는 세 가지로 구분된다", (t) => {
    const session = startSession(t, "s-update-fail");
    session.addPendingMessage({ id: "a", text: "처음" });

    assert.deepEqual(updatePendingAgentMessage("s-update-fail", "zzz", { text: "x" }), { delivered: false, updated: false });
    assert.deepEqual(updatePendingAgentMessage("s-update-fail", "a", { text: "  " }), {
        delivered: false,
        updated: false,
        error: "empty_message",
    });
    assert.deepEqual(updatePendingAgentMessage("s-update-fail", "a", { text: undefined }), {
        delivered: false,
        updated: false,
        error: "empty_message",
    });
    assert.equal(session.pendingUserMessages[0].text, "처음", "실패하면 텍스트가 그대로다");

    // 전달된 메시지는 빈 텍스트 검사보다 먼저 걸러진다.
    session.dropPendingMessages(new Set(["a"]));
    assert.deepEqual(updatePendingAgentMessage("s-update-fail", "a", { text: "x" }), { delivered: true, updated: false });
    assert.deepEqual(updatePendingAgentMessage("s-update-fail", "a", { text: " " }), { delivered: true, updated: false });
});

test("removePendingAgentMessage: 세 상태(없음/전달됨/대기중)를 구분한다", (t) => {
    const session = startSession(t, "s-remove-api");
    session.addPendingMessage({ id: "a", text: "1" });
    session.addPendingMessage({ id: "b", text: "2" });
    session.dropPendingMessages(new Set(["a"]));

    assert.deepEqual(removePendingAgentMessage("s-remove-api", "a"), { active: true, delivered: true, removed: false });
    assert.deepEqual(removePendingAgentMessage("s-remove-api", "zzz"), { active: true, delivered: false, removed: false });
    assert.deepEqual(removePendingAgentMessage("s-remove-api", "b"), { active: true, delivered: false, removed: true });
    assert.deepEqual(removePendingAgentMessage("s-remove-api", "b"), { active: true, delivered: false, removed: false });
    assert.deepEqual(session.pendingMessageIds(), []);
});

// ── 속성 ────────────────────────────────────────────────

test("불변 조건: enqueue 결과는 '다듬은 텍스트나 첨부가 있음'과 정확히 일치한다", (t) => {
    const session = startSession(t, "s-prop-enqueue");
    const gen = recordGen({ text: textGen({ maxLen: 12 }), attachments: arrayGen(textGen({ maxLen: 6 }), { maxLen: 2 }) });
    forAll(
        gen,
        ({ text, attachments }) => {
            const before = session.pendingUserMessages.length;
            const accepted = session.addPendingMessage({ text, attachments });
            const hasContent = text.trim().length > 0 || attachments.length > 0;
            if (accepted !== hasContent) return false;
            if (!accepted) return session.pendingUserMessages.length === before;
            const stored = session.pendingUserMessages.at(-1);
            // 저장된 텍스트는 항상 다듬어진 값이고, 첨부는 배열이다.
            return stored.text === text.trim() && Array.isArray(stored.attachments) && stored.attachments.length === attachments.length;
        },
        { runs: 60, seed: 5, label: "addPendingMessage 계약" },
    );
});

test("불변 조건: 적재한 id는 pendingMessageIds와 pendingAgentMessages에 모두 나타난다", (t) => {
    const session = startSession(t, "s-prop-ids");
    const gen = recordGen({ id: textGen({ maxLen: 5 }), text: textGen({ maxLen: 5 }) });
    forAll(
        gen,
        ({ id, text }) => {
            if (!id.trim() || !text.trim()) return true; // 빈 id/텍스트는 이 속성의 대상이 아니다
            const accepted = session.addPendingMessage({ id, text });
            if (!accepted) return false;
            const listed = pendingAgentMessages("s-prop-ids").some((m) => m.id === id && m.delivered === false);
            return session.pendingMessageIds().includes(id) && listed;
        },
        { runs: 40, seed: 3, label: "pending 목록 일관성" },
    );
});
