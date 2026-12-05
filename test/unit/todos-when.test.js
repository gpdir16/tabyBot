import assert from "node:assert/strict";
import test from "node:test";
import { applyWhen, bumpNextRun, describeTodoWhen, isPeriodDone, pendingSlotDelivered, resolveWhen } from "../../codes/lib/todos/store/when.js";

const TZ = "UTC";

function validResolved(result) {
    if (result.error) return false;
    if (!["none", "cron", "every", "at"].includes(result.kind)) return false;
    const filled = [result.cron, result.every, result.at].filter(Boolean);
    if (result.kind === "none" && filled.length) return false;
    if (result.kind !== "none" && filled.length !== 1) return false;
    if (result.nextRunAt != null && Number.isNaN(Date.parse(result.nextRunAt))) return false;
    return typeof result.timezone === "string" && result.timezone.length > 0;
}

test("resolveWhen: 종류별 정상 경로", () => {
    const cron = resolveWhen({ cron: "0 9 * * *", timezone: TZ });
    assert.equal(cron.kind, "cron");
    assert.equal(cron.every, "");
    assert.equal(cron.at, "");
    assert.ok(cron.nextRunAt);

    const every = resolveWhen({ every: "5m", timezone: TZ });
    assert.equal(every.kind, "every");
    assert.equal(every.every, "5m");
    assert.ok(every.nextRunAt);

    const at = resolveWhen({ at: "2099-01-01T00:00:00Z", timezone: TZ });
    assert.equal(at.kind, "at");
    assert.equal(at.at, "2099-01-01T00:00:00Z");
    assert.ok(at.nextRunAt);
});

test("resolveWhen: 스케줄이 없으면 none", () => {
    const result = resolveWhen({}, {}, "create");
    assert.equal(result.kind, "none");
    assert.equal(result.cron, "");
    assert.equal(result.every, "");
    assert.equal(result.at, "");
    assert.equal(result.nextRunAt, null);
});

test("resolveWhen: 두 개 이상 지정하면 오류", () => {
    const result = resolveWhen({ cron: "0 9 * * *", every: "5m", timezone: TZ });
    assert.equal(result.error, "Provide exactly one of cron, every, or at.");
});

test("resolveWhen: kind가 실제 값과 다르면 오류", () => {
    const result = resolveWhen({ kind: "every", cron: "0 9 * * *", timezone: TZ });
    assert.match(result.error, /does not match/);
});

test("resolveWhen: 잘못된 타임존은 오류", () => {
    const result = resolveWhen({ every: "5m", timezone: "Mars/Phobos" });
    assert.match(result.error, /invalid timezone/);
});

test("resolveWhen: 잘못된 크론과 절대 도달하지 않는 크론", () => {
    assert.match(resolveWhen({ cron: "nope", timezone: TZ }).error, /invalid cron/);
    assert.match(resolveWhen({ cron: "0 0 31 2 *", timezone: TZ }).error, /never fires/);
});

test("resolveWhen: kind none이면 스케줄 값을 비운다", () => {
    const result = resolveWhen({ kind: "none" }, { kind: "cron", cron: "0 9 * * *", timezone: TZ }, "update");
    assert.equal(result.kind, "none");
    assert.equal(result.cron, "");
    assert.equal(result.nextRunAt, null);
});

test("resolveWhen: clearWhen도 같은 효과", () => {
    const result = resolveWhen({ clearWhen: true }, {}, "update");
    assert.equal(result.kind, "none");
});

test("resolveWhen: 입력이 비면 기존 스케줄을 이어받는다", () => {
    const fallback = { kind: "every", every: "5m", timezone: TZ, nextRunAt: new Date(Date.now() + 300_000).toISOString() };
    const result = resolveWhen({}, fallback, "update");
    assert.equal(result.kind, "every");
    assert.equal(result.every, "5m");
    assert.equal(result.nextRunAt, fallback.nextRunAt, "update에서는 기존 슬롯을 유지");
});

test("resolveWhen: create에서는 기존 슬롯을 재사용하지 않는다", () => {
    const stale = new Date(Date.now() + 7 * 60_000).toISOString();
    const fallback = { kind: "every", every: "5m", timezone: TZ, nextRunAt: stale };
    const result = resolveWhen({}, fallback, "create");
    assert.equal(result.kind, "every");
    assert.notEqual(result.nextRunAt, stale, "create는 now+5m으로 다시 계산해야 한다");
    const delta = Date.parse(result.nextRunAt) - Date.now();
    assert.ok(delta > 290_000 && delta <= 300_000, `now+5m 근처여야 함 (실제 ${delta}ms)`);
});

test("resolveWhen: update에서 지난 at은 거부", () => {
    const fallback = { kind: "at", at: "2000-01-01T00:00:00Z", timezone: TZ };
    const result = resolveWhen({ at: "2000-01-02T00:00:00Z", timezone: TZ }, fallback, "update");
    assert.equal(result.error, "at must be in the future");
});

test("resolveWhen: 지난 at을 reopen 하면 다음 실행 없음", () => {
    const result = resolveWhen({ at: "2000-01-01T00:00:00Z", timezone: TZ }, {}, "reopen");
    assert.equal(result.kind, "at");
    assert.equal(result.nextRunAt, null);
});

test("resolveWhen: 지난 at을 apply 하면 즉시 실행 예약", () => {
    const result = resolveWhen({ at: "2000-01-01T00:00:00Z", timezone: TZ }, {}, "apply");
    assert.equal(result.kind, "at");
    assert.ok(result.nextRunAt);
    assert.ok(Date.parse(result.nextRunAt) > Date.now() - 5000);
});

test("resolveWhen: 잘못된 every 간격", () => {
    assert.ok(resolveWhen({ every: "10s", timezone: TZ }).error);
});

// 불변 조건: 성공 응답에는 항상 정확히 하나의 스케줄 값만 채워진다.
test("불변 조건: 성공 결과는 정확히 하나의 스케줄 필드만 갖는다", () => {
    const inputs = [
        { cron: "0 9 * * *", timezone: TZ },
        { every: "5m", timezone: TZ },
        { at: "2099-01-01T00:00:00Z", timezone: TZ },
        { kind: "none", timezone: TZ },
        { clearWhen: true, timezone: TZ },
        { timezone: TZ },
    ];
    for (const input of inputs) {
        for (const mode of ["create", "update", "reopen", "apply"]) {
            const result = resolveWhen(input, { kind: "every", every: "5m", timezone: TZ }, mode);
            assert.ok(validResolved(result), `${JSON.stringify(input)} mode=${mode} -> ${JSON.stringify(result)}`);
        }
    }
});

test("resolveWhen: 실패 결과에는 숫자 코드가 아니라 사람이 읽는 문자열이 있다", () => {
    for (const input of [{ every: "1s" }, { cron: "nope" }, { timezone: "Nope/Nope" }, { cron: "* * * * *", every: "1h" }]) {
        const result = resolveWhen(input, {}, "create");
        assert.equal(typeof result.error, "string");
        assert.ok(result.error.length > 0);
    }
});

test("applyWhen: 바뀐 필드를 복사하고 슬롯이 바뀌면 consumedSlot을 지운다", () => {
    const item = { kind: "every", every: "5m", cron: "", at: "", timezone: TZ, nextRunAt: "2026-01-01T00:00:00.000Z", consumedSlot: "x" };
    applyWhen(item, { kind: "every", every: "10m", cron: "", at: "", timezone: TZ, nextRunAt: "2026-01-01T00:10:00.000Z" });
    assert.equal(item.every, "10m");
    assert.equal(item.consumedSlot, null);
});

test("applyWhen: 슬롯이 같으면 consumedSlot을 유지한다", () => {
    const slot = "2026-01-01T00:00:00.000Z";
    const item = { nextRunAt: slot, consumedSlot: "x" };
    applyWhen(item, { kind: "every", every: "5m", cron: "", at: "", timezone: TZ, nextRunAt: slot });
    assert.equal(item.consumedSlot, "x");
});

test("bumpNextRun: at과 none은 다음 실행을 지운다", () => {
    for (const kind of ["at", "none", undefined]) {
        const item = { kind, nextRunAt: "2026-01-01T00:00:00.000Z" };
        bumpNextRun(item);
        assert.equal(item.nextRunAt, null);
    }
});

test("bumpNextRun: every는 from보다 뒤로 간다", () => {
    const from = new Date("2026-01-01T00:00:00Z");
    const item = { kind: "every", every: "5m", nextRunAt: "2025-12-31T23:00:00.000Z" };
    bumpNextRun(item, from);
    assert.ok(Date.parse(item.nextRunAt) > from.getTime());
    assert.equal(item.consumedSlot, "2025-12-31T23:00:00.000Z");
});

test("bumpNextRun: every 간격이 깨졌으면 null", () => {
    const item = { kind: "every", every: "broken", nextRunAt: null };
    bumpNextRun(item);
    assert.equal(item.nextRunAt, null);
});

test("bumpNextRun: cron은 다음 슬롯으로 넘어간다", () => {
    const from = new Date("2026-01-01T00:00:00Z");
    const item = { kind: "cron", cron: "0 * * * *", timezone: TZ, nextRunAt: "2026-01-01T00:00:00.000Z" };
    bumpNextRun(item, from);
    assert.equal(item.nextRunAt, "2026-01-01T01:00:00.000Z");
});

test("불변 조건: bumpNextRun은 미래 또는 null만 만든다", () => {
    const cases = [
        { kind: "every", every: "1m" },
        { kind: "every", every: "1d" },
        { kind: "cron", cron: "*/5 * * * *", timezone: TZ },
        { kind: "cron", cron: "0 0 1 1 *", timezone: TZ },
    ];
    for (const base of cases) {
        for (let i = 0; i < 10; i++) {
            const from = new Date(Date.UTC(2026, 0, 1) + i * 3_600_000);
            const item = { ...base, nextRunAt: new Date(from.getTime() - 86_400_000).toISOString() };
            bumpNextRun(item, from);
            if (item.nextRunAt === null) continue;
            assert.ok(Date.parse(item.nextRunAt) > from.getTime(), `${JSON.stringify(base)} from=${from.toISOString()}`);
        }
    }
});

test("pendingSlotDelivered: 알림 또는 실행이 슬롯 이후여야 참", () => {
    const slot = "2026-01-01T00:00:00.000Z";
    assert.equal(pendingSlotDelivered({ consumedSlot: slot, lastNotifiedAt: "2026-01-01T00:00:01.000Z" }), true);
    assert.equal(pendingSlotDelivered({ consumedSlot: slot, lastRunAt: "2026-01-01T00:00:01.000Z" }), true);
    assert.equal(pendingSlotDelivered({ consumedSlot: slot, lastNotifiedAt: "2025-12-31T23:59:59.000Z" }), false);
    assert.equal(pendingSlotDelivered({ consumedSlot: null }), false);
    assert.equal(pendingSlotDelivered({}), false);
});

test("isPeriodDone: 상태가 done이면 언제나 참", () => {
    assert.equal(isPeriodDone({ status: "done" }), true);
    assert.equal(isPeriodDone({ status: "open" }), false);
    assert.equal(isPeriodDone({}), false);
    assert.equal(isPeriodDone(null), false);
});

test("isPeriodDone: 스케줄이 없으면 거짓", () => {
    assert.equal(isPeriodDone({ status: "open", kind: "none", lastDoneAt: new Date().toISOString() }), false);
});

test("isPeriodDone: 완료 시각이 다음 실행보다 앞서고 알림보다 뒤면 참", () => {
    const now = Date.now();
    const item = {
        status: "open",
        kind: "every",
        every: "1h",
        lastDoneAt: new Date(now - 60_000).toISOString(),
        nextRunAt: new Date(now + 3_600_000).toISOString(),
        lastNotifiedAt: new Date(now - 120_000).toISOString(),
    };
    assert.equal(isPeriodDone(item), true);
});

test("isPeriodDone: 다음 실행이 이미 지났으면 거짓", () => {
    const now = Date.now();
    const item = {
        status: "open",
        kind: "every",
        lastDoneAt: new Date(now - 120_000).toISOString(),
        nextRunAt: new Date(now - 60_000).toISOString(),
        lastNotifiedAt: new Date(now - 180_000).toISOString(),
    };
    assert.equal(isPeriodDone(item), false);
});

test("isPeriodDone: 완료가 알림보다 앞서면 거짓", () => {
    const now = Date.now();
    const item = {
        status: "open",
        kind: "every",
        lastDoneAt: new Date(now - 120_000).toISOString(),
        nextRunAt: new Date(now + 3_600_000).toISOString(),
        lastNotifiedAt: new Date(now - 60_000).toISOString(),
    };
    assert.equal(isPeriodDone(item), false);
});

test("describeTodoWhen: 매일 반복 크론은 사람이 읽는 형태", () => {
    assert.equal(describeTodoWhen({ kind: "cron", cron: "30 9 * * *", timezone: "UTC" }), "every day 09:30 (UTC)");
    assert.equal(describeTodoWhen({ kind: "cron", cron: "0 0 1 * *", timezone: "UTC" }), "cron 0 0 1 * * (UTC)");
    assert.equal(describeTodoWhen({ kind: "every", every: "5m", timezone: "UTC" }), "every 5m (UTC)");
    assert.equal(describeTodoWhen({ kind: "none" }), "");
    assert.equal(describeTodoWhen(null), "");
});
