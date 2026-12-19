import { getSecretValues, listSecrets } from "./store.js";

const PLACEHOLDER_RE = /\{\{secret:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\}\}/g;

const INJECT_TOOLS = (name) => name === "xvfb_gui" || name === "file_patch" || name === "browser_type" || name.startsWith("mcp__");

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
    const isTerminal = toolName === "terminal_run";
    if (!isTerminal && !INJECT_TOOLS(toolName)) return { args, env: null };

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

    if (isTerminal) {
        const env = {};
        const command = String(args.command ?? "").replace(PLACEHOLDER_RE, (_, id) => {
            env[envNameFor(id)] = values.get(id);
            return `\${${envNameFor(id)}}`;
        });
        return { args: { ...args, command }, env };
    }
    return { args: walkStrings(args, (s) => s.replace(PLACEHOLDER_RE, (_, id) => values.get(id))), env: null };
}

function variantsOf(value) {
    const set = new Set([value, JSON.stringify(value).slice(1, -1), encodeURIComponent(value)]);
    for (const raw of [value, `${value}\n`]) {
        const b64 = Buffer.from(raw, "utf8").toString("base64");
        set.add(b64);
        set.add(b64.replace(/=+$/, ""));
    }
    return [...set].filter(Boolean);
}

const SHORT_LENGTH = 4;
const boundaryRe = (v) => new RegExp(`(?<![\\p{L}\\p{N}])${v.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}])`, "gu");

let compiled = { source: null, rules: [] };

function rules() {
    const source = getSecretValues();
    if (compiled.source === source) return compiled.rules;
    const list = [];
    for (const { id, value } of source) {
        for (const v of variantsOf(value)) list.push({ needle: v, label: placeholderFor(id), re: v.length < SHORT_LENGTH ? boundaryRe(v) : null });
    }
    list.sort((a, b) => b.needle.length - a.needle.length);
    compiled = { source, rules: list };
    return list;
}

const PLACEHOLDER_SPLIT_RE = /(\{\{secret:[0-9a-f-]{36}\}\})/;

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
