import { getAllSecretValues, getSecretValues, listSecrets } from "./store.js";

const PLACEHOLDER_RE = /\{\{secret:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\}\}/g;

const STORED_PLACEHOLDER_TOOLS = new Set(["mcp_add", "mcp_update"]);

export const placeholderFor = (id) => `{{secret:${id}}}`;

const envNameFor = (id) => `TABY_SECRET_${id.replaceAll("-", "")}`;

function availableHint() {
    const list = listSecrets();
    return list.length ? `Available secrets: ${list.map((s) => `${placeholderFor(s.id)} (${s.name})`).join(", ")}` : "No secrets are stored.";
}

function refsIn(text) {
    return [...String(text).matchAll(PLACEHOLDER_RE)].map((m) => m[1]);
}

function walkStrings(value, fn, depth = 0) {
    if (depth > 20) return value;
    if (typeof value === "string") return fn(value);
    if (Array.isArray(value)) return value.map((v) => walkStrings(v, fn, depth + 1));
    if (value && typeof value === "object") {
        const out = {};
        for (const [k, v] of Object.entries(value)) out[k] = walkStrings(v, fn, depth + 1);
        return out;
    }
    return value;
}

export function prepareToolSecrets(toolName, args) {
    if (STORED_PLACEHOLDER_TOOLS.has(toolName)) return { args, env: null };

    const used = new Set();
    walkStrings(args, (s) => {
        for (const id of refsIn(s)) used.add(id);
        return s;
    });
    if (!used.size) return { args, env: null };

    const values = new Map(getSecretValues().map((s) => [s.id, s.value]));
    const missing = [...used].filter((id) => !values.has(id));
    if (missing.length)
        return { error: `Unknown secret: ${missing.join(", ")}. ${availableHint()}. Ask the user with secret_request if it is missing.` };

    if (toolName === "terminal_run") {
        const env = {};
        const { command, ...rest } = args || {};
        const filledCommand = String(command ?? "").replace(PLACEHOLDER_RE, (_, id) => {
            env[envNameFor(id)] = values.get(id);
            return `\${${envNameFor(id)}}`;
        });
        const filledRest = walkStrings(rest, (s) => s.replace(PLACEHOLDER_RE, (_, id) => values.get(id)));
        return { args: { ...filledRest, command: filledCommand }, env: Object.keys(env).length ? env : null };
    }
    return { args: walkStrings(args, (s) => s.replace(PLACEHOLDER_RE, (_, id) => values.get(id))), env: null };
}

function variantsOf(value) {
    const set = new Set([value, JSON.stringify(value).slice(1, -1), encodeURIComponent(value), Buffer.from(value, "utf8").toString("hex")]);
    for (const raw of [value, `${value}\n`]) {
        const bytes = Buffer.from(raw, "utf8");
        const b64 = bytes.toString("base64");
        set.add(b64);
        set.add(b64.replace(/=+$/, ""));
        const b64url = bytes.toString("base64url");
        set.add(b64url);
        set.add(b64url.replace(/=+$/, ""));
    }
    return [...set].filter(Boolean);
}

const SHORT_LENGTH = 4;
const boundaryRe = (v) => new RegExp(`(?<![\\p{L}\\p{N}])${v.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}])`, "gu");

let compiled = { source: null, rules: [] };

function rules() {
    const source = getAllSecretValues();
    if (compiled.source === source) return compiled.rules;
    const list = [];
    for (const { id, value } of source) {
        for (const v of variantsOf(value)) list.push({ needle: v, label: placeholderFor(id), re: v.length < SHORT_LENGTH ? boundaryRe(v) : null });
    }
    list.sort((a, b) => b.needle.length - a.needle.length);
    compiled = { source, rules: list };
    return list;
}

const PLACEHOLDER_SPLIT_RE = /(\{\{secret:(?:provider-)?[0-9a-f-]{36}\}\})/;

function redactPlain(text, list) {
    let out = text;
    for (const { needle, label, re } of list) {
        if (re) out = out.replace(re, label);
        else if (out.includes(needle)) out = out.split(needle).join(label);
    }
    return out;
}

export function redactText(text) {
    if (typeof text !== "string" || !text) return text;
    const list = rules();
    if (!list.length) return text;
    return text
        .split(PLACEHOLDER_SPLIT_RE)
        .map((part, i) => (i % 2 ? part : redactPlain(part, list)))
        .join("");
}

export function redactDeep(value, depth = 0) {
    if (!rules().length || depth > 20) return value;
    if (typeof value === "string") return redactText(value);
    if (Array.isArray(value)) return value.map((v) => redactDeep(v, depth + 1));
    if (value && typeof value === "object") {
        const out = {};
        for (const [k, v] of Object.entries(value)) out[k] = k === "__image" ? v : redactDeep(v, depth + 1);
        return out;
    }
    return value;
}

export function fillSecretPlaceholders(value) {
    const values = new Map(getSecretValues().map((s) => [s.id, s.value]));
    return String(value ?? "").replace(PLACEHOLDER_RE, (match, id) => (values.has(id) ? values.get(id) : match));
}

export function formatSecretsForPrompt() {
    const list = listSecrets().filter((s) => !s.once);
    if (!list.length) return "- (none)";
    return list.map((s) => `- ${s.name}: \`${placeholderFor(s.id)}\``).join("\n");
}
