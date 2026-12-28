import { emit } from "../web/bus.js";
import { findAgentByNameOrId, firstAgent, firstAgentId, getAgent } from "../agents-store.js";

const MAX_CONSULT_DEPTH = 2;
const MAX_COLLEAGUE_QUESTIONS = 4;

export const consultAgentToolDefinitions = [
    {
        type: "function",
        function: {
            name: "consult_agent",
            description:
                "Talk to another agent as a peer. Both of you already know the user and shared context; only your specialties differ. Write what you need like a message to a colleague: include only facts from this turn, attachments, or your own results that the other agent cannot know from its memory or history. The colleague can ask you follow-up questions while working, and you answer them. Do not consult yourself or loop back to an agent already in this conversation.",
            parameters: {
                type: "object",
                properties: {
                    agent: {
                        type: "string",
                        description: "Target agent id or display name",
                    },
                    message: {
                        type: "string",
                        description:
                            "Message to the colleague. Do not restate the user's background or shared facts the colleague already knows; include new facts, paths, or the specific question.",
                    },
                },
                required: ["agent", "message"],
            },
        },
    },
];

export const colleagueToolDefinitions = [
    {
        type: "function",
        function: {
            name: "ask_colleague",
            description:
                "Ask the agent who requested this collaboration a follow-up question. Use when you need context only they have, such as what the user just sent, an attachment, or a result from their current turn. They answer and you continue.",
            parameters: {
                type: "object",
                properties: {
                    question: {
                        type: "string",
                        description: "One focused question for the requesting agent.",
                    },
                },
                required: ["question"],
            },
        },
    },
];

function responseText(content) {
    if (typeof content === "string") return content.trim();
    if (Array.isArray(content)) {
        return content
            .filter((part) => part?.type === "text")
            .map((part) => part.text || "")
            .join("")
            .trim();
    }
    return "";
}

export function validateConsultTarget({ callerId, targetId, consultDepth = 0, consultPath = [] }) {
    if (targetId === callerId) return "cannot consult yourself";
    const path = Array.isArray(consultPath) && consultPath.length ? consultPath : [callerId];
    if (path.includes(targetId)) return "cannot loop back to an agent already in this conversation";
    if (consultDepth >= MAX_CONSULT_DEPTH) return "consult_agent depth limit reached";
    return null;
}

export function buildColleaguePrompt({ caller, callerId, task }) {
    const callerName = caller?.name || callerId || "the requesting agent";
    return [
        `[Colleague message from ${callerName}]`,
        `You work with ${callerName} as peers. You both already know the user and shared context; only your specialties differ.`,
        `Use your own memory, history, workspace, skills, and tools. If you need something only ${callerName} knows, such as what the user just sent or an attachment, ask with ask_colleague and continue after the answer.`,
        `If another agent's specialty fits better, you may consult them too. Give the requesting agent what it needs to tell the user. Do not greet the user and do not address the user directly.`,
        "-----",
        task,
    ].join("\n");
}

export function buildColleagueQuestionMessages(ctx, { target, question, previous = [] }) {
    const messages = Array.isArray(ctx?.messages) ? ctx.messages : [];
    const callId = ctx?.toolCall?.id || null;
    const questionText = [
        `Your colleague ${target?.name || "the other agent"} asks you a follow-up question while working on your request.`,
        "Answer briefly and directly using everything you already know. Do not call tools and do not address the user.",
        "",
        question,
    ].join("\n");
    let anchor = -1;
    if (callId) {
        for (let i = messages.length - 1; i >= 0; i -= 1) {
            const message = messages[i];
            if (message?.role === "assistant" && Array.isArray(message.tool_calls) && message.tool_calls.some((call) => call?.id === callId)) {
                anchor = i;
                break;
            }
        }
    }
    if (anchor < 0) return [...messages, { role: "user", content: questionText }];

    const anchorMessage = messages[anchor];
    const after = messages.slice(anchor + 1);
    const answered = new Set(after.filter((message) => message?.role === "tool").map((message) => message.tool_call_id));
    const out = [...messages.slice(0, anchor + 1), ...after];
    for (const call of anchorMessage.tool_calls) {
        if (!call?.id || answered.has(call.id)) continue;
        const content =
            call.id === callId
                ? JSON.stringify({
                      colleague: target?.name || "",
                      question,
                      ...(previous.length ? { previous } : {}),
                      instruction: "Answer your colleague's question in plain text. Do not call tools.",
                  })
                : JSON.stringify({
                      status: "pending",
                      note: "This call has not finished yet. Answer your colleague's question without it.",
                  });
        out.push({ role: "tool", tool_call_id: call.id, content });
    }
    return out;
}

export async function executeAskColleague(_name, args, ctx = {}) {
    if (typeof ctx?.colleague?.ask !== "function") {
        return { error: "ask_colleague only works while answering another agent's request" };
    }
    const question = String(args?.question ?? "").trim();
    if (!question) return { error: "question is required" };
    return await ctx.colleague.ask(question);
}

export async function executeConsultAgent(_name, args, ctx = {}) {
    const query = String(args?.agent ?? "").trim();
    const message = String(args?.message ?? args?.task ?? "").trim();
    if (!query) return { error: "agent is required" };
    if (!message) return { error: "message is required" };

    const callerId = ctx.agentId || firstAgentId();
    const caller = getAgent(callerId) || firstAgent();
    const target = getAgent(query) || findAgentByNameOrId(query);
    if (!target) return { error: `unknown agent: ${query}` };

    const consultDepth = Number.isFinite(ctx.consultDepth) ? ctx.consultDepth : 0;
    const consultPath = Array.isArray(ctx.consultPath) && ctx.consultPath.length ? ctx.consultPath : [callerId];
    const invalid = validateConsultTarget({
        callerId,
        targetId: target.id,
        consultDepth,
        consultPath,
    });
    if (invalid) return { error: invalid };
    if (!target.uuid) return { error: `agent has no session: ${target.name}` };

    ctx.onStatusPhase?.("tools", `consult:${target.name}`);

    const exchanges = [];
    const askCaller = async (question) => {
        if (exchanges.length >= MAX_COLLEAGUE_QUESTIONS) {
            return { error: "question limit reached" };
        }
        if (!ctx.llm || typeof ctx.llm.complete !== "function") {
            return { error: "cannot reach the requesting agent" };
        }
        const messages = buildColleagueQuestionMessages(ctx, { target, question, previous: exchanges });
        const response = await ctx.llm.complete({
            messages,
            tool_choice: "none",
            stream: false,
            signal: ctx.signal,
        });
        const answer = responseText(response?.choices?.[0]?.message?.content);
        if (!answer) return { error: "the requesting agent did not answer" };
        exchanges.push({ question, answer });
        return { from: caller?.name || callerId, agentId: callerId, answer };
    };

    const prompt = buildColleaguePrompt({ caller, callerId, task: message });
    const { runAgent } = await import("../agent/loop.js");
    const { scheduleWork } = await import("../agent-queue.js");
    const { appendChatTurn } = await import("../agent/chat-history.js");

    const result = await scheduleWork(
        "user",
        async () => {
            const response = await runAgent(prompt, {
                chatId: target.uuid,
                sessionKey: target.uuid,
                agentId: target.id,
                consultDepth: consultDepth + 1,
                consultPath: [...consultPath, target.id],
                colleague: { ask: askCaller },
                session: ctx.signal
                    ? {
                          signal: ctx.signal,
                          isAborted: () => Boolean(ctx.signal.aborted),
                          drainPendingMessages: () => [],
                      }
                    : null,
            });
            if (response?.turnMessages?.length && !response.error) {
                try {
                    appendChatTurn(target.uuid, response.turnMessages, {
                        stats: response.stats,
                        verification: response.verification,
                    });
                    emit({ type: "turns_changed", conversationId: target.uuid });
                    emit({ type: "conversations_changed" });
                } catch (err) {
                    console.warn("tabyBot: consult session save failed:", err?.stack || err);
                }
            }
            return response;
        },
        { sessionKey: target.uuid },
    );

    const followUps = exchanges.length ? { followUps: exchanges } : {};

    if (result?.error && result.error !== "stopped_by_user") {
        return {
            agent: target.name,
            agentId: target.id,
            error: result.error,
            detail: result.errorDetail || null,
            text: result.text || null,
            ...followUps,
        };
    }

    return {
        agent: target.name,
        agentId: target.id,
        text: result?.text || "",
        silent: Boolean(result?.silent),
        ...followUps,
    };
}
