// 제공자마다 추론 필드 이름이 다르다(OpenRouter는 reasoning_details, DeepSeek는 reasoning_content). 같은 추론을 두 번 보내지 않게 하나만 남긴다.
const REASONING_FIELDS = ["reasoning_details", "reasoning_content", "reasoning"];

function pickReasoning(message) {
    if (Array.isArray(message.reasoning_details) && message.reasoning_details.length) return { reasoning_details: message.reasoning_details };
    if (typeof message.reasoning_content === "string" && message.reasoning_content) return { reasoning_content: message.reasoning_content };
    if (typeof message.reasoning === "string" && message.reasoning) return { reasoning: message.reasoning };
    return {};
}

export function stripReasoning(message) {
    if (message?.role === "assistant") for (const field of REASONING_FIELDS) delete message[field];
    return message;
}

function contentOf(value, fallback) {
    if (typeof value === "string" || Array.isArray(value)) return value;
    return fallback;
}

export function assistantMessageToPlain(message) {
    if (!message) {
        return { role: "assistant", content: "" };
    }

    if (!message.tool_calls?.length) {
        return {
            role: "assistant",
            content: contentOf(message.content, ""),
            ...pickReasoning(message),
        };
    }

    const tool_calls = message.tool_calls.map((tc) => {
        const name = tc.function?.name;
        if (!name) throw new Error("tool_call missing function.name");
        if (!tc.id) {
            throw new Error(`tool_call missing id (function=${name}). The provider is not OpenAI-compatible`);
        }
        return {
            id: tc.id,
            type: tc.type || "function",
            function: {
                name,
                arguments: typeof tc.function.arguments === "string" ? tc.function.arguments : JSON.stringify(tc.function.arguments ?? {}),
            },
        };
    });

    return {
        role: "assistant",
        content: contentOf(message.content, null),
        tool_calls,
        ...pickReasoning(message),
    };
}
