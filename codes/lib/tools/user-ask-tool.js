import { askUser, attachAskToToolCall, cancelPendingAsk } from "../agent/user-ask.js";

const USER_ASK_DESCRIPTION = [
    "Ask the user a question and wait for their answer (inline buttons + free text).",
    "Use when you need a decision or input only the user can give: which option to pick, a preference, missing materials, a required approval, or anything ambiguous that blocks progress.",
    "For an approval, name the exact action and scope and wait until the user clearly agrees or allows it (for example '동의' or '허용'). Do not use this to ask 'shall I continue?' when the user's request already covers the next safe step and no approval gate applies.",
    "Also works during scheduled todo runs. While you wait, the todo shows a 'needs answer' badge so the user can see you are blocked.",
    "Keep `question` to the question itself. Do not put explanations, findings, status updates, or conversation history in it; send those first with `user_say`, then ask a short, self-contained question. Markdown is supported in the question, but keep it focused.",
    "Pass short options (e.g. ['동의', '취소']). The user can also type a custom answer. The wait stays open until the user answers or sends a new message, so ask only what blocks you. For passwords, tokens, or codes, use secret_request instead.",
].join(" ");

function splitAskQuestion(raw) {
    const text = String(raw || "").trim();
    if (!text) return { question: "", preamble: "" };
    const parts = text
        .split(/\n\s*\n/)
        .map((part) => part.trim())
        .filter(Boolean);
    if (parts.length < 2) return { question: text, preamble: "" };
    let questionIndex = -1;
    for (let i = parts.length - 1; i >= 0; i -= 1) {
        if (/[?？]/.test(parts[i])) {
            questionIndex = i;
            break;
        }
    }
    if (questionIndex < 0) questionIndex = parts.length - 1;
    return {
        question: parts[questionIndex],
        preamble: parts.filter((_, i) => i !== questionIndex).join("\n\n"),
    };
}

export const userAskToolDefinitions = [
    {
        type: "function",
        function: {
            name: "user_ask",
            description: USER_ASK_DESCRIPTION,
            parameters: {
                type: "object",
                properties: {
                    question: {
                        type: "string",
                        description:
                            "The question itself only: short and self-contained. Put any context, explanation, or status update in a preceding user_say call, not here. Markdown is allowed.",
                    },
                    options: {
                        type: "array",
                        items: { type: "string" },
                        description: "Optional button labels (max 8). The user can also type a free-text answer.",
                    },
                },
                required: ["question"],
            },
        },
    },
];

export function executeUserAskTool(_name, args, ctx) {
    if (!ctx?.sessionKey) {
        return { error: "No active session. user_ask only works during a user message turn" };
    }

    const split = splitAskQuestion(args?.question);
    if (!split.question) return { error: "question is required" };

    const options = Array.isArray(args?.options) ? args.options.map((o) => String(o).trim()).filter(Boolean) : [];
    if (options.length > 8) return { error: "options must be at most 8" };

    const askPromise = askUser({
        sessionKey: ctx.sessionKey,
        question: split.question,
        options,
        todoId: ctx.todoId || null,
        onCreate: (ask) => attachAskToToolCall(ctx, { ...ask, ...(split.preamble ? { preamble: split.preamble } : {}) }),
    });

    const signal = ctx?.signal;
    if (!signal) return askPromise;

    return new Promise((resolve) => {
        const onAbort = () => {
            cancelPendingAsk(ctx.sessionKey, "aborted");
            resolve({ error: "aborted" });
        };
        if (signal.aborted) {
            onAbort();
            return;
        }
        signal.addEventListener("abort", onAbort, { once: true });
        askPromise.then(
            (r) => {
                signal.removeEventListener("abort", onAbort);
                resolve(r);
            },
            (err) => {
                signal.removeEventListener("abort", onAbort);
                resolve({ error: err?.message || String(err) });
            },
        );
    });
}
