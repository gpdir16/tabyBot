/* tabyBot 웹 클라이언트: 할 일 초안과 저장, 충돌 처리. */
((T) => {
    "use strict";

    T.todosCtx ??= {};
    const C = T.todosCtx;
    const { state } = T;
    const t = (k, v) => T.i18n.t(k, v);

    const eds = new Map();

    const doneOpen = { user: false, agent: false, jobs: false };

    let saving = false;
    const waiting = [];

    /* ── 편집 상태 ─────────────────────────────────────────── */
    function scheduleDraftFields(item) {
        const mode = C.whenMode(item);
        const weekly = C.cronWeekly(item.cron);
        const monthly = C.cronMonthly(item.cron);
        const every = C.everyParts(item.every);
        const at = item.kind === "at" ? C.atSeedInput(item) : "";
        return {
            mode,
            at,
            atSeed: at,
            atTz: C.validTz(item.timezone),
            dailyTime: C.dailyTime(item) || "09:00",
            dailyFromCron: mode === "daily",
            weeklyDow: weekly?.dow ?? 1,
            weeklyTime: weekly?.time || "09:00",
            weeklyFromCron: mode === "weekly",
            monthlyDom: monthly?.dom ?? 1,
            monthlyTime: monthly?.time || "09:00",
            monthlyFromCron: mode === "monthly",
            every: item.every || "",
            everyN: every?.n ?? 30,
            everyUnit: every?.unit || "m",
            cron: item.cron || "",
            cronText: item.cron || "",
            cronFromItem: item.kind === "cron",
            tz: C.validTz(item.timezone),
            keepMode: ["cronKeep", "everyKeep"].includes(mode) ? mode : null,
        };
    }

    function makeDraft(item) {
        return {
            title: item.title || "",
            prompt: item.prompt || "",
            base: item.updatedAt || null,
            ...scheduleDraftFields(item),
            schedTouched: false,
            orig: { title: item.title || "", prompt: item.prompt || "" },
            origSched: schedSig(item),
        };
    }

    function edFor(id) {
        let ed = eds.get(id);
        if (!ed) {
            ed = { id, draft: null, busy: null };
            eds.set(id, ed);
        }
        return ed;
    }

    function draftOf(ed) {
        if (!ed.draft) {
            const item = C.item(ed.id);
            ed.draft = item ? makeDraft(item) : null;
        }
        return ed.draft;
    }

    let lastGoneToast = { id: null, at: 0 };

    function toastGone(id) {
        const now = Date.now();
        if (lastGoneToast.id === id && now - lastGoneToast.at < 4000) return;
        lastGoneToast = { id, at: now };
        T.toast.show("info", t("todosErrGone"));
    }

    function lock() {
        if (!saving) {
            saving = true;
            return Promise.resolve();
        }
        return new Promise((resolve) => waiting.push(resolve));
    }

    function unlock() {
        const next = waiting.shift();
        if (next) next();
        else saving = false;
    }

    function schedSig(it) {
        return JSON.stringify([it.status, it.kind, it.cron, it.every, it.at, it.timezone]);
    }

    function rebaseDraft(d, fresh) {
        if (!d || !fresh) return false;
        let clashed = false;
        for (const f of ["title", "prompt"]) {
            if (String(d[f] || "") === String(d.orig?.[f] || "")) d[f] = fresh[f] || "";
            else if (String(fresh[f] || "") !== String(d.orig?.[f] || "")) clashed = true;
        }
        if (d.schedTouched && schedSig(fresh) !== d.origSched) clashed = true;
        d.origSched = schedSig(fresh);
        d.orig = { title: fresh.title || "", prompt: fresh.prompt || "" };
        d.base = fresh.updatedAt || null;
        if (!d.schedTouched) Object.assign(d, scheduleDraftFields(fresh));
        return clashed;
    }

    async function rebaseConflict(ed) {
        try {
            await state.fetchTodos();
            const fresh = C.item(ed.id);
            if (fresh && ed.draft) rebaseDraft(ed.draft, fresh);
        } catch {
            // 실패해도 다음 이벤트나 재접속 때 다시 받는다
        }
    }

    function errorCode(err) {
        return err?.payload?.error ?? err?.payload;
    }

    function toastPatchError(code) {
        T.toast.show("error", code === "title" ? t("todosNoTitle") : t("todosErrSchedule"));
    }

    function commitDraft(ed) {
        if (!ed) return Promise.resolve(true);
        ed.busy ||= sendDraft(ed).finally(() => {
            ed.busy = null;
        });
        return ed.busy;
    }

    async function sendDraft(ed) {
        await lock();
        try {
            if (!ed.draft) return true;
            pullFields(ed);
            const parsed = draftToPatch(ed.draft);
            if (parsed.error) {
                toastPatchError(parsed.error);
                return false;
            }
            if (!Object.keys(parsed.body).length) {
                ed.draft = null;
                return true;
            }
            await T.api.updateTodo(ed.id, { ...parsed.body, baseUpdatedAt: ed.draft.base });
            ed.draft = null;
            T.toast.show("info", t("todosAutoSaved"));
            await C.refresh();
            return true;
        } catch (err) {
            if (errorCode(err) === "not_found") {
                ed.draft = null;
                toastGone(ed.id);
                C.refresh().catch(() => {
                    /* 실패해도 다음 이벤트나 재접속 때 다시 받는다 */
                });
                return true;
            }
            if (errorCode(err) === "conflict") await rebaseConflict(ed);
            T.toast.show("error", C.humanErr(err));
            return false;
        } finally {
            unlock();
        }
    }

    function setScheduleValue(d, key, value, current = d[key]) {
        if (value !== current) d.schedTouched = true;
        d[key] = value;
    }

    function pullFields(ed) {
        const d = ed?.draft;
        if (!d) return;
        const main = T.windows.get(`t:${ed.id}`)?.body;
        if (main) {
            const title = main.querySelector(".td-edit-title");
            const prompt = main.querySelector(".td-edit-prompt");
            if (title) d.title = title.value;
            if (prompt) d.prompt = prompt.value;
        }
        const when = T.windows.get(`t.when:${ed.id}`)?.body;
        if (!when) return;
        const q = (sel) => when.querySelector(sel);
        const mode = d.mode;
        const time = q(".td-time");
        if (time) setScheduleValue(d, mode === "weekly" ? "weeklyTime" : mode === "monthly" ? "monthlyTime" : "dailyTime", time.value);
        const num = q(".td-num");
        if (num) {
            const key = mode === "monthly" ? "monthlyDom" : "everyN";
            setScheduleValue(d, key, num.value, String(d[key]));
        }
        const sel = q(".td-sel");
        if (sel) {
            if (mode === "weekly") setScheduleValue(d, "weeklyDow", Number(sel.value));
            else setScheduleValue(d, "everyUnit", sel.value);
        }
        const cron = q(".td-cron");
        if (cron) setScheduleValue(d, "cronText", cron.value, d.cronText || "");
        const date = q(".td-date");
        if (date) setScheduleValue(d, "at", date.value, d.at || "");
    }

    const SCHEDULE_ERROR = { error: "schedule" };

    function cronAtTime(time) {
        const parts = String(time || "").split(":");
        return `${Number(parts[1]) || 0} ${Number(parts[0]) || 0}`;
    }

    function scheduleTimezone(d) {
        const atModes = d.mode === "today" || d.mode === "tomorrow" || d.mode === "custom";
        const keepItemTz =
            d.mode === "every" ||
            d.mode === "cronKeep" ||
            (d.mode === "daily" && d.dailyFromCron) ||
            (d.mode === "weekly" && d.weeklyFromCron) ||
            (d.mode === "monthly" && d.monthlyFromCron) ||
            (d.mode === "cron" && d.cronFromItem) ||
            (atModes && !!d.atTz);
        return keepItemTz ? d.tz || d.atTz || C.serverTz() : C.serverTz();
    }

    function timedCronFields(tz, { time, suffix }) {
        const tm = String(time || "").trim();
        if (!tm) return SCHEDULE_ERROR;
        return { fields: { cron: `${cronAtTime(tm)} ${suffix}`, every: "", at: "", ...(tz ? { timezone: tz } : {}) } };
    }

    function everyFields(d) {
        const n = Number(d.everyN);
        const every = Number.isInteger(n) && n > 0 ? `${n}${d.everyUnit || "m"}` : d.every;
        if (!String(every || "").trim()) return SCHEDULE_ERROR;
        return { fields: { every, cron: "", at: "" } };
    }

    function customCronFields(d, tz) {
        const cron = String(d.cronText || "").trim();
        if (!cron) return SCHEDULE_ERROR;
        return { fields: { cron, every: "", at: "", ...(tz ? { timezone: tz } : {}) } };
    }

    function atFields(d, tz) {
        if (!String(d.at || "").trim()) return SCHEDULE_ERROR;
        let at = d.at;
        const atFrame = d.atTz || C.serverTz();
        if (d.mode === "today") {
            const shown = (C.wallClockDate(d.at, atFrame) || new Date(Number.NaN)).getTime();
            at = Number.isFinite(shown) && shown > Date.now() ? d.at : C.todayDefault(d.atTz);
        }
        if (d.mode === "tomorrow") at = d.at || C.localAt(1, 9, 0, d.atTz);
        if (!at) at = C.todayDefault(d.atTz);
        return { fields: { at, cron: "", every: "", ...(tz ? { timezone: tz } : {}) } };
    }

    function scheduleFields(d) {
        const tz = scheduleTimezone(d);
        switch (d.mode) {
            case "none":
                return { fields: { kind: "none", clearWhen: true, cron: "", every: "", at: "" } };
            case "daily":
                return timedCronFields(tz, { time: d.dailyTime, suffix: "* * *" });
            case "weekly":
                return timedCronFields(tz, { time: d.weeklyTime, suffix: `* * ${d.weeklyDow}` });
            case "monthly": {
                const dom = Number(d.monthlyDom);
                if (!Number.isInteger(dom) || dom < 1 || dom > 31) return SCHEDULE_ERROR;
                return timedCronFields(tz, { time: d.monthlyTime, suffix: `${dom} * *` });
            }
            case "every":
                return everyFields(d);
            case "cron":
                return customCronFields(d, tz);
            case "everyKeep":
            case "cronKeep":
                return { fields: {} }; // 기존 일정을 그대로 둔다
            default:
                return atFields(d, tz);
        }
    }

    function draftToPatch(d) {
        const title = String(d.title || "").trim();
        if (!title || !C.hasVisible(title)) return { error: "title" };
        const body = {};
        if (title !== String(d.orig?.title || "").trim()) body.title = title;
        if ((d.prompt || "") !== (d.orig?.prompt || "")) body.prompt = d.prompt || "";
        if (!d.schedTouched) return { body };
        const schedule = scheduleFields(d);
        if (schedule.error) return schedule;
        return { body: { ...body, ...schedule.fields } };
    }

    /* ── 행 부품 ───────────────────────────────────────────── */
    async function toggleEnabled(item) {
        const ed = eds.get(item.id);
        if (ed?.draft && !(await commitDraft(ed))) {
            C.redraw();
            return;
        }
        await lock();
        try {
            const cur = C.item(item.id);
            if (!cur || cur.enabled !== item.enabled) return;
            await T.api.updateTodo(item.id, { enabled: !item.enabled });
            T.toast.show("info", item.enabled ? t("todosPaused") : t("todosResumed"));
            await C.refresh();
        } catch (err) {
            T.toast.show("error", C.humanErr(err));
            C.redraw();
        } finally {
            unlock();
        }
    }

    C.eds = eds;
    C.doneOpen = doneOpen;
    C.edFor = edFor;
    C.draftOf = draftOf;
    C.toastGone = toastGone;
    C.lock = lock;
    C.unlock = unlock;
    C.rebaseDraft = rebaseDraft;
    C.commitDraft = commitDraft;
    C.toastPatchError = toastPatchError;
    C.pullFields = pullFields;
    C.draftToPatch = draftToPatch;
    C.toggleEnabled = toggleEnabled;
})(window.Taby);
