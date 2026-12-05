import fs from "node:fs";
import path from "node:path";
import { CODES_DIR } from "../paths.js";
import { readMemoryFile, readAgentMemoryFile, formatAgentMemoryFilesListForPrompt, agentMemoryFilePath, agentMemoryDirPath } from "../memory-file.js";
import { firstAgent, formatPeerAgentsForPrompt, getAgent } from "../agents-store.js";
import { loadAgentConfig, loadUserConfig } from "../config-loader.js";
import { buildGenerationPolicyVars, normalizeContextTriggerPercent } from "../user-settings.js";
import { formatTodosForPrompt } from "../todos/store.js";
import { estimateContentTokens } from "../llm/vision.js";
import { estimateTextTokens, tokenScale } from "../llm/token-estimate.js";
import { hydrateUserContent } from "../web/attachments.js";
import { formatSkillsListForPrompt } from "../skills-catalog.js";
import { formatSecretsForPrompt } from "../secrets/vault.js";
import { buildEnvironmentPromptVars, buildFilesystemPromptBlock, buildRuntimeInfoLine, renderSystemPrompt } from "./system-prompt.js";
import { formatPastSessionsForPrompt, turnToMessages, cloneStoredMessage } from "./chat-history.js";
import { isStandalonePendingTurn } from "./history/messages.js";
import { pickVolatileVars, resolvePromptState } from "./prompt-state.js";
const SYSTEM_PATH = path.join(CODES_DIR, "lib", "prompts", "system.txt");

export function countTokens(text) {
    return estimateTextTokens(typeof text === "string" ? text : (JSON.stringify(text) ?? ""));
}

export function countMessagesTokens(messages) {
    let total = 0;
    for (const m of messages) {
        if (Array.isArray(m.content)) {
            total += estimateContentTokens(m.content);
        } else {
            total += countTokens(m.content);
        }
        if (m.tool_calls) total += countTokens(JSON.stringify(m.tool_calls));
    }
    return total;
}

export function countRequestTokens(messages, { model = "", toolTokens = 0 } = {}) {
    return Math.ceil((countMessagesTokens(messages) + toolTokens) * tokenScale(model));
}

function truncateForPrompt(text, { enabled = false, maxChars = 120000 } = {}) {
    const value = text || "";
    if (!enabled || value.length <= maxChars) return value;
    return `${value.slice(0, maxChars)}\n\n...[memory truncated]...`;
}

function agentIdentityText(agentId) {
    const agent = getAgent(agentId) || firstAgent();
    if (!agent) return "You are tabyBot. Handle general work.";
    const workingStyle = agent.persona?.trim() || "Do the work the user assigned to this agent.";
    if (agent.personaMode === "roleplay") {
        return `You are **${agent.name}** (id: \`${agent.id}\`).\nRoleplay mode is style only: the Persona section is your character. Stay in character in chat, keep casual replies short and plain like real messages, and don't narrate stage directions.\nWorking style: ${workingStyle}\nFollow this working style. Shared tabyBot rules still apply. Private memory: \`${agentMemoryFilePath(agent.id)}\``;
    }
    return `You are **${agent.name}** (id: \`${agent.id}\`).\nWorking style: ${workingStyle}\nFollow this working style. Shared tabyBot rules still apply. Private memory: \`${agentMemoryFilePath(agent.id)}\``;
}

function agentPersonaText(agentId) {
    const agent = getAgent(agentId) || firstAgent();
    if (agent?.personaMode !== "roleplay") return "";
    const details = String(agent.personaDetails || "").trim();
    if (!details) {
        return "### Persona description\nNo character description is configured. Build a consistent character from the agent name and the conversation.";
    }
    return `### Persona description\n${details}`;
}

function agentMemoryText(agentId, opts) {
    if (!agentId) return "- (none. Use shared memory.md)";
    return truncateForPrompt(readAgentMemoryFile(agentId), opts).trim() || "(empty)";
}

function buildSystemMessageContent({
    truncateMemory = false,
    maxMemoryChars = 120000,
    runtimeInfo = {},
    promptStateChatId = null,
    historyMessages = [],
} = {}) {
    const template = fs.readFileSync(SYSTEM_PATH, "utf8");
    const rt = runtimeInfo || {};
    const config = loadUserConfig();
    const pastSessions = formatPastSessionsForPrompt(rt.sessionKey);
    const todoBlocks = formatTodosForPrompt(rt.agentId);
    const agentId = rt.agentId || firstAgent()?.id;
    const vars = {
        ...buildEnvironmentPromptVars(),
        FILESYSTEM_BLOCK: buildFilesystemPromptBlock(),
        SKILLS_LIST: formatSkillsListForPrompt(),
        SECRETS_LIST: formatSecretsForPrompt(),
        RUNTIME_INFO: buildRuntimeInfoLine({ ...rt, language: config.language }),
        MEMORY: truncateForPrompt(readMemoryFile(), { enabled: truncateMemory, maxChars: maxMemoryChars }),
        AGENT_MEMORY_PATH: agentMemoryFilePath(agentId),
        AGENT_MEMORY_DIR: agentMemoryDirPath(agentId),
        AGENT_MEMORY_FILES_LIST: formatAgentMemoryFilesListForPrompt(agentId),
        AGENT_IDENTITY: agentIdentityText(rt.agentId),
        AGENT_PERSONA: agentPersonaText(rt.agentId),
        AGENT_MEMORY: agentMemoryText(agentId, { enabled: truncateMemory, maxChars: maxMemoryChars }),
        PEER_AGENTS: formatPeerAgentsForPrompt(agentId) || "- (none)",
        PAST_SESSIONS_LIST: pastSessions,
        ...buildGenerationPolicyVars(config),
        TODO_LIST: todoBlocks.list,
        TODO_SUGGEST_LIST: todoBlocks.suggestions,
        SCHEDULE_JOBS: todoBlocks.jobs,
    };
    const { systemVars, stateUpdate } = resolvePromptState(promptStateChatId, { ...vars, ...pickVolatileVars(vars) }, historyMessages);
    return { systemContent: renderSystemPrompt(template, systemVars).trim(), stateUpdate };
}

function dropOwnedPendingTurns(history, excludeMessageIds) {
    const owned = new Set(excludeMessageIds || []);
    if (!owned.size) return history || [];
    return (history || []).filter((turn) => !(isStandalonePendingTurn(turn) && owned.has(turn.messages[0].id)));
}

function dropPendingCurrent(history, userMessage) {
    if (!history?.length) return history || [];
    const last = history[history.length - 1];
    const msgs = last?.messages || [];
    if (msgs.length !== 1 || msgs[0]?.role !== "user" || msgs[0].id) return history;
    const lastText = typeof msgs[0].content === "string" ? msgs[0].content.trim() : "";
    const incoming = String(userMessage || "").trim();
    if (lastText === incoming) return history.slice(0, -1);
    return history;
}

function toLlmMessage(message) {
    const cloned = cloneStoredMessage(message);
    delete cloned.imageUrl;
    if (cloned.role === "user") {
        const text = typeof cloned.content === "string" ? cloned.content : "";
        cloned.content = hydrateUserContent(text, cloned.attachments, { visionEnabled: false });
        return cloned;
    }
    delete cloned.attachments;
    return cloned;
}

export function buildInitialMessages(
    userMessage,
    {
        truncateMemory = false,
        maxMemoryChars = 120000,
        history = [],
        attachments = [],
        modelMeta = null,
        runtimeInfo = {},
        excludeMessageIds = [],
        promptStateChatId = null,
    } = {},
) {
    const visionEnabled = modelMeta?.supportsVision === true;
    const currentFiles = Array.isArray(attachments) ? attachments : [];
    const historyForPrompt = dropPendingCurrent(dropOwnedPendingTurns(history, excludeMessageIds), userMessage);
    const historyMessages = historyForPrompt.flatMap((turn) => turnToMessages(turn).map(toLlmMessage));
    const { systemContent, stateUpdate } = buildSystemMessageContent({
        truncateMemory,
        maxMemoryChars,
        runtimeInfo,
        promptStateChatId,
        historyMessages,
    });

    const messages = [{ role: "system", content: systemContent }, ...historyMessages];
    messages.push({
        role: "user",
        content: hydrateUserContent(userMessage, currentFiles, { visionEnabled }),
        ...(currentFiles.length ? { attachments: currentFiles } : {}),
        ...(stateUpdate ? { stateUpdate } : {}),
    });
    return messages;
}

export function getContextWindow(modelMeta) {
    return modelMeta?.contextWindow || 128000;
}

export const DEFAULT_CONTEXT_TRIGGER_TOKENS = 500_000;
const KEEP_RECENT_TOKENS = 30_000;

export function resolveCompressTriggerTokens({ contextWindow, percent, mode = "default", fixedTokens = DEFAULT_CONTEXT_TRIGGER_TOKENS }) {
    const percentTokens = Math.floor((contextWindow * percent) / 100);
    if (mode === "percent") return percentTokens;
    if (mode === "fixed") return fixedTokens;
    return Math.min(percentTokens, fixedTokens);
}

export function getCompressTriggerTokens(modelMeta, provider = null) {
    const agent = loadAgentConfig();
    const global = normalizeContextTriggerPercent(loadUserConfig().contextTriggerPercent, agent.contextCompressTriggerPercent ?? 75);
    const pct = normalizeContextTriggerPercent(provider?.contextTriggerPercent, global);
    const presetPercent = Number(provider?.contextTriggerPercent) || 0;
    const fixedTokens = Number(provider?.contextTriggerTokens) || 0;
    const mode = fixedTokens > 0 ? "fixed" : presetPercent > 0 ? "percent" : "default";
    return resolveCompressTriggerTokens({
        contextWindow: getContextWindow(modelMeta),
        percent: pct,
        mode,
        fixedTokens: fixedTokens || DEFAULT_CONTEXT_TRIGGER_TOKENS,
    });
}

export function getKeepRecentTokenBudget(modelMeta, provider = null) {
    return Math.min(KEEP_RECENT_TOKENS, Math.floor(getCompressTriggerTokens(modelMeta, provider) / 2));
}

export function getContextLimit(modelMeta) {
    const agent = loadAgentConfig();
    const pct = agent.contextThresholdPercent ?? 90;
    return Math.floor((getContextWindow(modelMeta) * pct) / 100);
}
