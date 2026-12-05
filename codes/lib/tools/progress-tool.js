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
    if (ctx?.sessionKey) {
        emit({ type: "progress", conversationId: ctx.sessionKey, steps });
    }
    const done = steps.filter((s) => s.done).length;
    return { ok: true, done, total: steps.length };
}
