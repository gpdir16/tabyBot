import { sanitizeMessagesForApi } from "./sanitize-messages.js";
import { requestWithRetry, stoppedError, streamWithFallback, throwIfAborted } from "./transport.js";

let OpenAI;

export async function createOpenAIClient({ baseURL, apiKey, extraHeaders = {} }) {
    OpenAI ??= (await import("openai")).default;
    return new OpenAI({
        apiKey,
        baseURL,
        defaultHeaders: extraHeaders,
    });
}

function completionPayload(completion) {
    const choice = completion.choices?.[0];
    if (!choice) throw new Error("Empty LLM response");
    return {
        choices: [
            {
                message: choice.message,
                finish_reason: choice.finish_reason,
            },
        ],
        usage: completion.usage ?? null,
        model: completion.model || null,
    };
}

function joinTextOnlyContent(messages) {
    return messages.map((m) =>
        Array.isArray(m.content) && m.content.every((part) => part?.type === "text")
            ? { ...m, content: m.content.map((part) => part.text).join("\n\n") }
            : m,
    );
}

function buildParams({ model, messages, tools, tool_choice, thinkingLevel, thinkingParam, providerRouting }) {
    const params = { model, messages: joinTextOnlyContent(sanitizeMessagesForApi(messages)) };

    const level = String(thinkingLevel || "").toLowerCase();
    if (level && level !== "off") {
        params[thinkingParam || "reasoning_effort"] = level;
    }

    if (providerRouting) params.provider = providerRouting;

    if (tools?.length && tool_choice !== "none") {
        params.tools = tools;
        params.tool_choice = tool_choice ?? "auto";
    }
    return params;
}

const REASONING_TEXT_KEYS = new Set(["text", "summary", "data"]);

class StreamAccumulator {
    constructor() {
        this.content = "";
        this.usage = null;
        this.finishReason = null;
        this.toolCalls = new Map();
        this.model = null;
        this.reasoning = "";
        this.reasoningContent = "";
        this.reasoningDetails = new Map();
    }

    add(chunk, onTextDelta) {
        if (chunk.usage) this.usage = chunk.usage;
        if (chunk.model) this.model = chunk.model;
        const choice = chunk.choices?.[0];
        if (!choice) return;
        if (choice.finish_reason) this.finishReason = choice.finish_reason;
        const delta = choice.delta;
        if (!delta) return;
        if (delta.content) {
            this.content += delta.content;
            onTextDelta(delta.content, this.content);
        }
        if (Array.isArray(delta.tool_calls)) {
            for (const tc of delta.tool_calls) this.addToolCallDelta(tc);
        }
        if (typeof delta.reasoning === "string") this.reasoning += delta.reasoning;
        if (typeof delta.reasoning_content === "string") this.reasoningContent += delta.reasoning_content;
        if (Array.isArray(delta.reasoning_details)) {
            for (const detail of delta.reasoning_details) this.addReasoningDetail(detail);
        }
    }

    addReasoningDetail(detail) {
        if (!detail || typeof detail !== "object") return;
        const idx = Number.isInteger(detail.index) ? detail.index : 0;
        const acc = this.reasoningDetails.get(idx);
        if (!acc) {
            this.reasoningDetails.set(idx, { ...detail });
            return;
        }
        for (const [key, value] of Object.entries(detail)) {
            if (value == null) continue;
            if (REASONING_TEXT_KEYS.has(key) && typeof value === "string") acc[key] = (acc[key] || "") + value;
            else acc[key] = value;
        }
    }

    addToolCallDelta(tc) {
        const idx = Number.isInteger(tc.index) ? tc.index : 0;
        const acc = this.toolCalls.get(idx) || { id: "", type: "function", function: { name: "", arguments: "" } };
        if (tc.id) acc.id = tc.id;
        if (tc.type) acc.type = tc.type;
        if (tc.function?.name) acc.function.name += tc.function.name;
        if (tc.function?.arguments) acc.function.arguments += tc.function.arguments;
        this.toolCalls.set(idx, acc);
    }

    toResult() {
        const message = { role: "assistant", content: this.content || "" };
        if (this.toolCalls.size) {
            message.tool_calls = [...this.toolCalls.entries()].sort((a, b) => a[0] - b[0]).map(([, v]) => v);
        }
        if (this.reasoningDetails.size) {
            message.reasoning_details = [...this.reasoningDetails.entries()].sort((a, b) => a[0] - b[0]).map(([, v]) => v);
        }
        if (this.reasoningContent) message.reasoning_content = this.reasoningContent;
        if (this.reasoning) message.reasoning = this.reasoning;
        return { choices: [{ message, finish_reason: this.finishReason || "stop" }], usage: this.usage, model: this.model };
    }
}

export function chatCompletions({
    client,
    model,
    messages,
    tools,
    tool_choice,
    stream = false,
    onTextDelta,
    signal,
    thinkingLevel,
    thinkingParam = "reasoning_effort",
    providerRouting,
    headers,
    attempts = 2,
}) {
    const params = buildParams({ model, messages, tools, tool_choice, thinkingLevel, thinkingParam, providerRouting });
    throwIfAborted(signal);

    const requestOptions = { signal, headers, maxRetries: 0 };

    const requestNonStream = async () => completionPayload(await client.chat.completions.create({ ...params, stream: false }, requestOptions));

    const runStream = async (partial) => {
        const acc = new StreamAccumulator();
        const streamResp = await client.chat.completions.create({ ...params, stream: true, stream_options: { include_usage: true } }, requestOptions);
        for await (const chunk of streamResp) {
            if (signal?.aborted) throw stoppedError(acc.content);
            acc.add(chunk, onTextDelta);
            partial.text = acc.content;
        }
        return acc.toResult();
    };

    if (stream && onTextDelta) {
        return streamWithFallback({ signal, runStream, runFallback: requestNonStream, attempts });
    }
    return requestWithRetry(signal, requestNonStream, { attempts });
}

const pingCapField = new Map();

export async function chatCompletionsPing({
    client,
    model,
    messages,
    tools,
    tool_choice,
    signal,
    thinkingLevel,
    thinkingParam = "reasoning_effort",
    providerRouting,
    headers,
}) {
    const params = buildParams({ model, messages, tools, tool_choice, thinkingLevel, thinkingParam, providerRouting });
    const id = `${client.baseURL}|${model}`;
    const fields =
        pingCapField.get(id) === "max_completion_tokens" ? ["max_completion_tokens", "max_tokens"] : ["max_tokens", "max_completion_tokens"];
    let lastErr = null;
    for (const field of fields) {
        try {
            const completion = await client.chat.completions.create({ ...params, stream: false, [field]: 1 }, { signal, headers, maxRetries: 0 });
            pingCapField.set(id, field);
            return completion.usage ?? undefined;
        } catch (err) {
            if (signal?.aborted || err?.status !== 400) throw err;
            lastErr = err;
        }
    }
    throw lastErr;
}
