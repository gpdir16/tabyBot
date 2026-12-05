export const VOLATILE_PROMPT_SECTIONS = [
    { key: "WORKING_STYLE_POLICY", title: "Working style" },
    { key: "CAPTCHA_POLICY", title: "CAPTCHA" },
    { key: "NSFW_POLICY", title: "NSFW content policy" },
    { key: "ACTION_APPROVAL_POLICY", title: "Action control" },
    { key: "INJECTION_DEFENSE_POLICY", title: "Prompt injection defense" },
    { key: "HIGH_SECURITY_POLICY", title: "High security mode" },
    { key: "SKILLS_LIST", title: "Available skills" },
    { key: "SECRETS_LIST", title: "Stored secrets" },
    { key: "AGENT_MEMORY_FILES_LIST", title: "Bot memory topic files" },
    { key: "AGENT_IDENTITY", title: "Current agent" },
    { key: "AGENT_PERSONA", title: "Persona" },
    { key: "PEER_AGENTS", title: "Other agents (this session)" },
    { key: "RUNTIME_INFO", title: "Runtime" },
    { key: "AGENT_MEMORY", title: "Agent memory (this agent only)" },
    { key: "MEMORY", title: "Current memory.md" },
    { key: "PAST_SESSIONS_LIST", title: "Past sessions (4 most recently archived)" },
    { key: "TODO_LIST", title: "Todos: Open" },
    { key: "TODO_SUGGEST_LIST", title: "Todos: Pending suggestions" },
    { key: "SCHEDULE_JOBS", title: "Todos: Your automations" },
];

const UPDATE_INTRO =
    "[context update: these sections changed after the system prompt was written. Each one replaces the matching system prompt section.]";

export function formatStateUpdate(update) {
    const vars = update?.vars;
    if (!vars || typeof vars !== "object") return "";
    const parts = [];
    for (const { key, title } of VOLATILE_PROMPT_SECTIONS) {
        if (!Object.hasOwn(vars, key)) continue;
        const value = String(vars[key] ?? "").trim();
        parts.push(`### ${title}\n${value || "(empty)"}`);
    }
    return parts.length ? `${UPDATE_INTRO}\n\n${parts.join("\n\n")}` : "";
}
