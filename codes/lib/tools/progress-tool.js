// report_progress 도구: 여러 단계를 거치는 작업에서 모델이 스스로 단계를 선언하고 완료를 알린다.
// 모델이 전체 체크리스트를 통째로 보낸다(상태 교체 방식) — 화면은 그것을 실제 N/M 진행바와
// 체크리스트로 그린다. 빠른 한 단계 답변에는 쓰지 않는다(시스템 프롬프트의 안내 참고).
import { emit } from "../web/bus.js";

const PROGRESS_DESCRIPTION = [
    "REQUIRED on user-requested work that needs multiple distinct steps (roughly 3+ tool calls): creating/deleting many items, setup, migration, multi-part builds, batch processing.",
    "Report the step checklist of the task. The user sees it as a live progress checklist with a progress bar.",
    "Send the FULL list of steps with their current done state every time — each call replaces the previous list.",
    "Call it once when you start the task (all steps not done yet), and again each time a step completes (or when the plan changes).",
    "Keep titles short and outcome-shaped ('Back up the database'). Skip it for quick one-step answers.",
].join(" ");

export const progressToolDefinitions = [
    {
        type: "function",
        function: {
            name: "report_progress",
            description: PROGRESS_DESCRIPTION,
            parameters: {
                type: "object",
                properties: {
                    steps: {
                        type: "array",
                        description: "The full checklist in order",
                        maxItems: 20,
                        items: {
                            type: "object",
                            properties: {
                                title: { type: "string", description: "Short, outcome-shaped step name" },
                                done: { type: "boolean" },
                            },
                            required: ["title", "done"],
                        },
                    },
                },
                required: ["steps"],
            },
        },
    },
];

export function executeProgressTool(args, ctx) {
    const raw = Array.isArray(args?.steps) ? args.steps : null;
    if (!raw?.length) return { error: "steps must be a non-empty array" };
    if (raw.length > 20) return { error: "too many steps (max 20)" };
    const steps = [];
    for (const s of raw) {
        const title = String(s?.title ?? "")
            .trim()
            .slice(0, 120);
        if (!title) return { error: "every step needs a title" };
        steps.push({ title, done: s?.done === true });
    }
    // 라이브 화면의 체크리스트로 즉시 전달한다.
    if (ctx?.sessionKey) {
        emit({ type: "progress", conversationId: ctx.sessionKey, steps });
    }
    const done = steps.filter((s) => s.done).length;
    return { ok: true, done, total: steps.length };
}
