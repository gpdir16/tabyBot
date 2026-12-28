import fs from "node:fs";
import path from "node:path";
import { SESSION_DIR, SHARED_MEMORY_PATH, SKILLS_DIR as USER_SKILLS_DIR } from "../paths.js";
import { agentBackgroundEnabled, agentMemoryPath, listAgents } from "../agents-store.js";
import { extractSessionTextLines } from "../agent/chat-history.js";
import { createLlmClient } from "../llm/client.js";
import { readJsonFile, writeFileAtomic } from "../atomic-file.js";
import { getDreamingConfig } from "../self-improvement.js";
import { defaultTimeZone, isValidTimeZone } from "../scheduling/time.js";
import { localDateKey, takeDailySnapshot } from "./backup.js";
import { assistantMessageToPlain } from "../llm/messages.js";
import { applySkillOps, describeSkillOp, listUserSkills, removeOrphanSkillDirs } from "./skills.js";
import { appendDreamDiary, loadDreamingState, saveDreamingState } from "./state.js";
import { executeSweepTool, formatMemoryIndex, formatSkillIndex, sweepToolDefinitions } from "./sweep-tools.js";

const PER_FILE_CHAR_CAP = 6000;
const TOTAL_CHAR_CAP = 24000;
const MAX_SESSION_FILES = 200;
const MAX_SWEEP_ROUNDS = 8;
const MAX_SWEEP_TOOL_CALLS = 40;
const ROUTINE_WATCH_STALE_MS = 14 * 24 * 3600 * 1000;
const ROUTINE_PROMOTE_DAYS = 3;

function sweptAgents() {
    return listAgents().filter(agentBackgroundEnabled);
}

function readFull(filePath) {
    try {
        return fs.readFileSync(filePath, "utf8");
    } catch {
        return "";
    }
}

function collectCandidates(state) {
    const candidates = [];
    let scannedFiles = 0;
    let totalChars = 0;

    for (const agent of sweptAgents()) {
        const root = path.join(SESSION_DIR, agent.uuid);
        const manifest = readJsonFile(path.join(root, "manifest.json"));
        if (!manifest?.sessions?.length) continue;

        const entries = [...manifest.sessions].sort((a, b) => String(b.startedAt || "").localeCompare(String(a.startedAt || "")));
        for (const entry of entries.slice(0, MAX_SESSION_FILES)) {
            const filePath = path.join(root, entry.file);
            let mtime;
            try {
                mtime = fs.statSync(filePath).mtimeMs;
            } catch {
                continue;
            }
            const key = `${agent.uuid}/${entry.file}`;
            const prev = state.ingested[key];
            if (prev && prev.mtime === mtime && prev.done) continue;

            const data = readJsonFile(filePath);
            const lines = extractSessionTextLines(data?.turns);
            const base = prev?.lines || 0;
            const fresh = lines.slice(base);
            if (!fresh.length) {
                state.ingested[key] = { mtime, lines: lines.length, done: true };
                continue;
            }

            scannedFiles += 1;
            let consumed = 0;
            for (const line of fresh) {
                const len = line.text.length + 40;
                if (len > PER_FILE_CHAR_CAP) {
                    consumed += 1;
                    continue;
                }
                if (totalChars + len > TOTAL_CHAR_CAP) break;
                candidates.push({
                    agent: agent.id,
                    agentName: agent.name,
                    session: entry.id,
                    role: line.role,
                    at: line.at,
                    text: line.text,
                });
                totalChars += len;
                consumed += 1;
                if (totalChars >= TOTAL_CHAR_CAP) break;
            }
            state.ingested[key] = { mtime, lines: base + consumed, done: consumed >= fresh.length };
            if (totalChars >= TOTAL_CHAR_CAP) return { candidates, scannedFiles };
        }
    }
    return { candidates, scannedFiles };
}

function memoryTargets() {
    const targets = [{ target: "shared", label: "memory.md", filePath: SHARED_MEMORY_PATH }];
    for (const agent of sweptAgents()) {
        targets.push({
            target: agent.id,
            label: `${agent.id}/memory.md`,
            filePath: agentMemoryPath(agent.id),
        });
    }
    return targets;
}

function formatCandidates(candidates) {
    if (!candidates.length) return "(none)";
    return candidates.map((c, i) => `#${i + 1} [${c.agentName}/${c.session} ${c.at || ""}] ${c.role}: ${c.text}`).join("\n\n");
}

const DEEP_SYSTEM = `You are the memory and skill maintenance pass of a personal AI assistant. This is a "dream" sweep that runs on a schedule, outside any live conversation.

You work in a read-only investigation loop:
1. You receive an index of CURRENT MEMORY files (target, size, section headings), an index of SKILLS (slug, last update date, size, description), and CANDIDATES: conversation lines produced since the last sweep (user and assistant messages only). Candidates can be empty.
2. Use the read-only tools to inspect memory files, user skills, archived sessions (session_search, session_read), and agent workspace documents. Read a memory file before copying a find substring from it; read a skill before proposing replace or append for it. You may take several rounds of tool calls.
3. When investigation is done, stop calling tools and return one JSON object. The tools cannot modify anything; every change must be in the JSON. The JSON is validated and applied after you reply.

Searchable public information (strict, overrides keeping and merging):
- Never add or keep facts that an external search can easily recover: news articles and market moves, prices and exchange rates, subscription prices and refund policies, product specs, release notes, public schedules, school or government notices, policies, documentation, and general knowledge.
- If a candidate is a public lookup or news item, ignore it even if the user asked about it and the assistant answered. Do not record that exchange.
- If an existing memory entry is mostly a public fact or news summary, remove the whole entry. Delete it even when it mentions that the user asked or what the assistant replied. Do not replace it with a shorter public summary.
- Keep only standalone durable user-specific decisions, preferences, holdings, or commitments that still make sense without the public detail. If nothing remains after removing the public detail, remove the entry.
- Skills hold reusable procedures and user-specific choices. Delete public prices, limits, refund policies, changelogs, specs, and documentation from skills, and never add them.

Maintain memory and skills: keep what matters, move misplaced entries to the right scope, remove expired or unneeded entries, and merge duplicates. Return a JSON object:
{"ops":[{"op":"add"|"replace"|"remove"|"move","target":"shared"|"<agentId>","to":"<destination target for move>","section":"<heading without ##>","find":"<exact existing substring>","text":"declarative fact","reason":"why"}],"skillOps":[{"op":"remove"|"replace"|"append","skill":"<slug>","find":"<exact existing substring for replace>","text":"...","reason":"why"}],"routines":[{"target":"<agentId>","key":"<slug>","text":"<activity>, usually around <HH:MM> local","day":"<YYYY-MM-DD of that candidate>"}],"summary":"<one line>"}

Memory scopes (enforce every run):
- target "shared" holds ONLY basic user facts every agent needs: name/identity, age range, region, school or occupation, reply language and tone, stable communication and collaboration preferences, and long-term interests or fields the user is learning. Never put one agent's work there.
- target "<agentId>" holds only that agent's private context: projects, tasks, schedules, holdings, watchlists, devices, workspaces, tools, decisions, and references.
- "## Routines" belongs in the observing agent's private memory, never in "shared".
- Scope audit (do this even when CANDIDATES is empty): read every memory file in the index at least once, then scan it. When an entry is in the wrong scope, emit one move op: {"op":"move","target":"<wrong>","to":"<correct>","section":"<heading>","find":"<exact existing substring>","text":"<full fact text>","reason":"wrong scope"}. Do not leave a copy behind or duplicate the fact.

Adding:
- Promote only what still matters in a week: stable user facts, preferences, corrections, decisions, durable project context. Skip small talk, one-off task details, anything secret-shaped.
- Never add information that an external search can easily recover: public news details, prices and exchange rates, product specs, release notes, public schedules, policies, documentation, or general knowledge. If a public event matters, keep only the durable user-specific decision, preference, or consequence that cannot be found by searching.
- Write declarative facts ("User prefers concise replies"), never self-instructions ("Always reply concisely").
- Routines are recurring time-anchored user patterns ("studies Japanese around 21:00"). If the user explicitly stated it as a routine, "add" it under "## Routines" of the observing agent's memory (never "shared", or every agent would nudge it). Format: "- <activity>, usually around <HH:MM> local". If you only OBSERVED it in candidates, do NOT write memory; emit it in "routines" instead. Sightings accumulate across sweeps and auto-promote after 3 separate days. Remove "## Routines" entries the user clearly dropped.

Writing style:
- Write new or replaced memory and skill text without em dashes (U+2014) or middle dots (U+00B7). Use a period or a comma instead of an em dash, and a comma or a conjunction instead of a middle dot. Do not rewrite code blocks, commands, URLs, or file paths for style.

Expired and unnecessary cleanup (do this even when CANDIDATES is empty):
- Today's date and timezone are in the user message. Judge dates against them. Remove or replace entries that expired or stopped being needed: past exams, appointments, bookings, trips, deadlines, reminders, and temporary plans; finished one-off tasks and their paths or links; resolved incidents; abandoned projects; outdated snapshots; links, offers, and promotions that ended.
- Delete entries that only restate easily searchable public information, including news details, prices, specs, policies, public schedules, and documentation. If an entry mixes public detail with a durable user-specific consequence, replace it with only that short consequence when it still matters; otherwise remove it.
- Merge duplicates and near-duplicates into one entry. Replace contradictions with the newest fact. Delete entries the user corrected or dropped.
- Keep stable user facts, preferences, ongoing commitments, future deadlines, and decisions whose reason would be costly to rediscover. Prefer the existing wording when it is still accurate.
- Never keep secrets, passwords, tokens, or one-time codes in memory. Delete them without copying them anywhere.
- Use replace, remove, or move instead of adding a second copy.

Skills:
- Review the SKILLS index first. Use sweep_read_skill to inspect a skill before editing, removing, or comparing it with another skill.
- Skills hold reusable procedures, not public reference dumps. Delete public facts that can be looked up again (prices, limits, changelogs, policies, specs) and keep the procedure plus user-specific preferences and decisions.
- Keep user skills that hold a reusable procedure. Remove unused, obsolete, or duplicate/overlapping skills; merge the useful part into one skill before removing the other. Update stale instructions or descriptions with replace or append instead of keeping two copies.
- A skill's "replace" needs "find" occurring exactly once in its SKILL.md (copy it from sweep_read_skill output); "append" adds text at the end; "remove" deletes the skill folder. Edit only user skills shown in the SKILLS index; never edit built-in or shared skills.

Scope and safety:
- "add" appends "- <text>" under the "## <section>" heading (created if missing). "replace" and "remove" require "find": a substring that occurs EXACTLY ONCE in the target file. Copy it verbatim from the content returned by sweep_read_memory.
- "move" removes "find" from "target" and appends "- <text>" under "## <section>" (or "## General") in "to". "target" and "to" must differ; "find" must occur exactly once.
- Never touch the "## Setup" section.

Zero ops is a valid, common result. Do not invent memories to justify the run. When done, stop calling tools and respond with the JSON object only. No prose, no code fences.`;

export function parseDecision(text) {
    const trimmed = String(text || "").trim();
    const start = trimmed.indexOf("{");
    const end = trimmed.lastIndexOf("}");
    if (start === -1 || end <= start) throw new Error("no JSON object in maintenance reply");
    const parsed = JSON.parse(trimmed.slice(start, end + 1));
    return {
        ops: Array.isArray(parsed?.ops) ? parsed.ops : [],
        skillOps: Array.isArray(parsed?.skillOps) ? parsed.skillOps : [],
        routines: Array.isArray(parsed?.routines) ? parsed.routines : [],
        summary: typeof parsed?.summary === "string" ? parsed.summary : "",
    };
}

function parseToolArgs(tc) {
    try {
        const parsed = JSON.parse(tc.function?.arguments || "{}");
        return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
    } catch {
        return null;
    }
}

async function runToolCall(tc, executeTool, state, maxToolCalls) {
    if (state.calls >= maxToolCalls) return { error: "tool call limit reached" };
    const args = parseToolArgs(tc);
    if (!args) return { error: "arguments must be a JSON object" };
    state.calls += 1;
    try {
        return await executeTool(tc.function?.name || "", args);
    } catch (err) {
        return { error: err?.message || String(err) };
    }
}

export async function runSweepAgent({
    llm,
    messages,
    toolDefinitions = sweepToolDefinitions,
    executeTool,
    maxRounds = MAX_SWEEP_ROUNDS,
    maxToolCalls = MAX_SWEEP_TOOL_CALLS,
}) {
    const history = [...messages];
    const state = { calls: 0 };
    let forceFinal = false;
    let lastError = null;

    for (let round = 1; round <= maxRounds; round++) {
        const allowTools = !forceFinal && round < maxRounds && state.calls < maxToolCalls;
        const response = await llm.complete({
            messages: history,
            ...(allowTools ? { tools: toolDefinitions, tool_choice: "auto" } : {}),
        });
        const raw = response?.choices?.[0]?.message;
        if (!raw) throw new Error("empty maintenance reply");
        const calls = Array.isArray(raw.tool_calls) ? raw.tool_calls : [];

        if (allowTools && calls.length) {
            history.push(assistantMessageToPlain(raw));
            for (const tc of calls) {
                const result = await runToolCall(tc, executeTool, state, maxToolCalls);
                history.push({ role: "tool", tool_call_id: tc.id, content: JSON.stringify(result ?? {}) });
            }
            continue;
        }

        const content = typeof raw.content === "string" ? raw.content : "";
        try {
            return { decision: parseDecision(content), rounds: round, toolCalls: state.calls };
        } catch (err) {
            lastError = err;
            if (forceFinal || round >= maxRounds) break;
            history.push({ role: "assistant", content });
            history.push({
                role: "user",
                content: "Your previous reply was not a valid JSON object. Return the final JSON object only, with no prose or code fences.",
            });
            forceFinal = true;
        }
    }
    throw lastError || new Error("maintenance agent did not return JSON");
}

function countOccurrences(haystack, needle) {
    if (!needle) return 0;
    let count = 0;
    let idx = haystack.indexOf(needle);
    while (idx !== -1) {
        count += 1;
        idx = haystack.indexOf(needle, idx + needle.length);
    }
    return count;
}

function sectionBounds(content, section) {
    const re = /^##\s+(.+?)\s*$/gm;
    for (const match of content.matchAll(re)) {
        const name = match[1].trim().toLowerCase();
        const bodyStart = match.index + match[0].length;
        const next = /^##\s/m.exec(content.slice(bodyStart));
        const end = next ? bodyStart + next.index : content.length;
        if (name === section.trim().toLowerCase()) return { start: match.index, bodyStart, end };
    }
    return null;
}

function normalizeSectionName(section) {
    return String(section || "")
        .trim()
        .replace(/^#+\s*/, "")
        .trim();
}

function normalizeFactText(text) {
    return String(text || "")
        .trim()
        .replace(/^[-*]\s+/, "");
}

function insideSetupSection(content, index) {
    const setup = sectionBounds(content, "Setup");
    return Boolean(setup && index >= setup.start && index < setup.end);
}

function applyAdd(content, section, text) {
    const name = normalizeSectionName(section);
    const fact = `- ${normalizeFactText(text)}`;
    const bounds = name ? sectionBounds(content, name) : null;
    if (!bounds) {
        const heading = `## ${name || "General"}`;
        return `${content.trimEnd()}\n\n${heading}\n${fact}\n`;
    }
    const body = content.slice(bounds.bodyStart, bounds.end).trimEnd();
    const newBody = `${body}\n${fact}\n`;
    const rest = content.slice(bounds.end);
    return content.slice(0, bounds.bodyStart) + newBody + (rest ? `\n${rest}` : "");
}

function applyReplace(content, find, text) {
    if (countOccurrences(content, find) !== 1) return null;
    return content.replace(find, () => String(text || "").trim());
}

function applyRemove(content, find) {
    if (find.includes("\n")) {
        if (countOccurrences(content, find) !== 1) return null;
        return content.replace(find, () => "").replace(/\n{3,}/g, "\n\n");
    }
    const lines = content.split("\n");
    const hits = lines.map((l, i) => (l.includes(find) ? i : -1)).filter((i) => i >= 0);
    if (hits.length !== 1) return null;
    lines.splice(hits[0], 1);
    return lines.join("\n").replace(/\n{3,}/g, "\n\n");
}

export function resolveTarget(op, targets) {
    const target = String(op?.target || "shared");
    if (op?.file) return null;
    return targets.find((t) => t.target === target) || null;
}

function resolveMoveDestination(op, targets) {
    const to = String(op?.to || "").trim();
    if (!to) return null;
    return targets.find((t) => t.target === to) || null;
}

export function validateOp(op, targets) {
    if (!op || typeof op !== "object") return "not an object";
    const kind = String(op.op || "");
    if (!["add", "replace", "remove", "move"].includes(kind)) return `unknown op: ${kind}`;
    const target = resolveTarget(op, targets);
    if (!target) return "unknown target";
    if (kind === "add") {
        if (!String(op.text || "").trim()) return "add needs text";
        if (normalizeSectionName(op.section).toLowerCase() === "setup") return "Setup section is off-limits";
    } else if (kind === "move") {
        const dest = resolveMoveDestination(op, targets);
        if (!dest) return "unknown destination";
        if (dest.filePath === target.filePath) return "move needs a different target";
        if (!String(op.find || "").trim()) return "move needs find";
        if (normalizeSectionName(op.section).toLowerCase() === "setup") return "Setup section is off-limits";
    } else {
        if (!String(op.find || "").trim()) return `${kind} needs find`;
        if (kind === "replace" && !String(op.text || "").trim()) return "replace needs text";
    }
    return null;
}

export function applyOps(ops, { targets }) {
    const results = [];
    const contents = new Map();

    const loadContent = (filePath) => {
        if (!contents.has(filePath)) contents.set(filePath, fs.existsSync(filePath) ? fs.readFileSync(filePath, "utf8") : "");
        return contents.get(filePath);
    };

    for (const op of Array.isArray(ops) ? ops : []) {
        const invalid = validateOp(op, targets);
        if (invalid) {
            results.push({ op, ok: false, detail: invalid });
            continue;
        }
        const target = resolveTarget(op, targets);
        const content = loadContent(target.filePath);
        const findIdx = op.find ? content.indexOf(String(op.find)) : -1;
        if (op.find && findIdx !== -1 && insideSetupSection(content, findIdx)) {
            results.push({ op, ok: false, detail: "find lands inside ## Setup" });
            continue;
        }

        if (op.op === "move") {
            const dest = resolveMoveDestination(op, targets);
            const destContent = loadContent(dest.filePath);
            const nextSource = applyRemove(content, op.find);
            const nextDest = applyAdd(destContent, String(op.section || "General"), op.text ?? normalizeFactText(op.find));
            if (nextSource === null || nextSource === content || nextDest === destContent) {
                results.push({ op, ok: false, detail: "find not unique or not found" });
                continue;
            }
            contents.set(target.filePath, nextSource);
            contents.set(dest.filePath, nextDest);
            writeFileAtomic(dest.filePath, nextDest);
            writeFileAtomic(target.filePath, nextSource);
            results.push({ op, ok: true, detail: `${target.label} -> ${dest.label}` });
            continue;
        }

        let next = null;
        if (op.op === "add") next = applyAdd(content, String(op.section || "General"), op.text);
        else if (op.op === "replace") next = applyReplace(content, op.find, op.text);
        else next = applyRemove(content, op.find);

        if (next === null || next === content) {
            results.push({ op, ok: false, detail: "find not unique or not found" });
            continue;
        }
        contents.set(target.filePath, next);
        writeFileAtomic(target.filePath, next);
        results.push({ op, ok: true, detail: target.label });
    }

    return results;
}

function protectedInlineRanges(line) {
    const ranges = [];
    for (const re of [/`+[^`\n]*?`+/g, /https?:\/\/[^\s<>`)\]]+/g]) {
        for (const match of line.matchAll(re)) {
            ranges.push([match.index, match.index + match[0].length]);
        }
    }
    return ranges;
}

function isQuotedLiteral(line, index) {
    const quote = line[index - 1];
    if (!quote || quote !== line[index + 1]) return false;
    if (!"'\"‘’“”".includes(quote)) return false;
    const before = line[index - 2];
    return !before || /[\s([]/.test(before);
}

function normalizeStyleLine(line) {
    const ranges = protectedInlineRanges(line);
    const isProtected = (index) => ranges.some(([start, end]) => index >= start && index < end);
    let out = line;
    for (let i = out.length - 1; i >= 0; i--) {
        const char = out[i];
        if (char !== "\u00b7" && char !== "\u2014") continue;
        if (isProtected(i) || isQuotedLiteral(out, i)) continue;
        let start = i;
        let end = i + 1;
        while (start > 0 && (out[start - 1] === " " || out[start - 1] === "\t")) start -= 1;
        while (end < out.length && (out[end] === " " || out[end] === "\t")) end += 1;
        if (start === 0) continue;
        if (end === out.length) {
            if (char === "\u00b7") out = out.slice(0, start);
            continue;
        }
        if (/\s/.test(out[start - 1]) || /\s/.test(out[end])) continue;
        out = `${out.slice(0, start)}${char === "\u00b7" ? ", " : ". "}${out.slice(end)}`;
    }
    return out;
}

export function normalizeStyleText(text, { skipSetup = false } = {}) {
    const lines = String(text ?? "").split("\n");
    let inFence = false;
    let inSetup = false;
    const out = [];
    for (const line of lines) {
        if (/^\s*```/.test(line)) {
            inFence = !inFence;
            out.push(line);
            continue;
        }
        if (inFence) {
            out.push(line);
            continue;
        }
        const heading = /^##\s+(.+?)\s*$/.exec(line);
        if (heading) inSetup = heading[1].toLowerCase() === "setup";
        out.push(skipSetup && inSetup ? line : normalizeStyleLine(line));
    }
    return out.join("\n");
}

export function normalizeStoredStyle(targets, { skillsDir = USER_SKILLS_DIR } = {}) {
    let changed = 0;
    const normalizeFile = (filePath, skipSetup) => {
        const before = readFull(filePath);
        if (!before) return;
        const after = normalizeStyleText(before, { skipSetup });
        if (after === before) return;
        writeFileAtomic(filePath, after);
        changed += 1;
    };
    for (const target of targets) normalizeFile(target.filePath, true);
    for (const skill of listUserSkills({ skillsDir })) {
        if (skill.hasSkill) normalizeFile(skill.file, false);
    }
    return changed;
}

export function describeOp(op) {
    const target = String(op.target || "shared");
    const what = op.op === "add" ? `"${normalizeFactText(op.text).slice(0, 80)}"` : `"${String(op.find || "").slice(0, 60)}"`;
    if (op.op === "move")
        return `move ${target}->${String(op.to || "")}/${op.section || "General"} "${normalizeFactText(op.text || op.find).slice(0, 80)}"`;
    const where = `${target}${op.section ? `/${op.section}` : ""}`;
    return `${op.op} on ${where} ${what}`;
}

function accumulateRoutines(routines, state, { diary = [], targets }) {
    state.routineWatch = state.routineWatch || {};
    const now = Date.now();
    const agents = new Set(sweptAgents().map((a) => a.id));
    const promotions = [];

    for (const raw of Array.isArray(routines) ? routines : []) {
        const target = String(raw?.target || "");
        const key = String(raw?.key || "")
            .trim()
            .toLowerCase()
            .replace(/\s+/g, "-")
            .slice(0, 60);
        const day = /^\d{4}-\d{2}-\d{2}/.exec(String(raw?.day || ""))?.[0] || "";
        const text = String(raw?.text || "")
            .trim()
            .slice(0, 200);
        if (!agents.has(target) || !key || !day || !text) continue;

        const watchKey = `${target}/${key}`;
        state.routineWatch[watchKey] ??= { days: [], text, lastSeen: 0 };
        const entry = state.routineWatch[watchKey];
        if (!Array.isArray(entry.days)) entry.days = [];
        entry.text = text;
        entry.lastSeen = now;
        if (!entry.days.includes(day)) entry.days.push(day);
        if (entry.days.length < ROUTINE_PROMOTE_DAYS) continue;

        const memText = readFull(agentMemoryPath(target)).toLowerCase();
        const activity = entry.text
            .split(/\s+—\s+|,\s+usually around\b/)[0]
            .replace(/^[-*]\s+/, "")
            .trim()
            .toLowerCase();
        if (activity && memText.includes(activity)) {
            delete state.routineWatch[watchKey];
            continue;
        }
        promotions.push({
            op: "add",
            target,
            section: "Routines",
            text: entry.text,
            reason: `observed on ${entry.days.length} separate days`,
        });
        delete state.routineWatch[watchKey];
    }

    for (const [wk, entry] of Object.entries(state.routineWatch)) {
        if (now - (entry?.lastSeen || 0) > ROUTINE_WATCH_STALE_MS) delete state.routineWatch[wk];
    }
    const watchKeys = Object.keys(state.routineWatch);
    if (watchKeys.length > 100) {
        for (const wk of watchKeys
            .sort((a, b) => (state.routineWatch[a]?.lastSeen || 0) - (state.routineWatch[b]?.lastSeen || 0))
            .slice(0, watchKeys.length - 100)) {
            delete state.routineWatch[wk];
        }
    }

    for (const op of promotions) {
        const results = applyOps([op], { targets });
        const r = results[0];
        diary.push(
            `- ${r?.ok ? "promoted routine" : "routine rejected"} ${describeOp(r?.op || op)}${r?.ok ? "" : `: ${r?.detail || "apply failed"}`}`,
        );
    }
    return promotions.length;
}

export async function runDreamSweep({ trigger = "cron" } = {}) {
    const cfg = getDreamingConfig();
    const timeZone = isValidTimeZone(cfg.timezone) ? cfg.timezone : defaultTimeZone();
    const now = new Date();
    const today = localDateKey(now, timeZone);
    const state = loadDreamingState();
    const diary = [`## ${now.toISOString()} sweep (${trigger})`];

    try {
        const snapshot = await takeDailySnapshot({ timeZone, now });
        diary.push(snapshot.skipped ? `- snapshot: already taken for ${snapshot.date}` : `- snapshot: ${snapshot.date} (${snapshot.copied} file(s))`);
    } catch (err) {
        diary.push(`- snapshot failed: ${err?.message || err}`);
    }

    let orphans = [];
    try {
        orphans = await removeOrphanSkillDirs({ skillsDir: USER_SKILLS_DIR });
    } catch (err) {
        diary.push(`- orphan skill cleanup failed: ${err?.message || err}`);
    }
    for (const slug of orphans) diary.push(`- removed skill folder without SKILL.md: ${slug}`);

    const { candidates, scannedFiles } = collectCandidates(state);
    diary.push(`- Scanned ${scannedFiles} session file(s) and found ${candidates.length} candidate line(s)`);

    const targets = memoryTargets();
    const skills = listUserSkills({ skillsDir: USER_SKILLS_DIR });
    const agents = listAgents();

    let llm;
    let decision;
    try {
        llm = await createLlmClient();
        const result = await runSweepAgent({
            llm,
            messages: [
                { role: "system", content: DEEP_SYSTEM },
                {
                    role: "user",
                    content: [
                        `Today: ${today} (${timeZone})`,
                        "",
                        "## CURRENT MEMORY",
                        "",
                        formatMemoryIndex(targets),
                        "",
                        "## SKILLS",
                        "",
                        "User skills (editable):",
                        formatSkillIndex(skills),
                        "",
                        "## CANDIDATES",
                        "",
                        formatCandidates(candidates),
                        "",
                        "Use the read-only tools to inspect memory, user skills, archived sessions, and workspace documents before deciding. When done, return JSON only.",
                    ].join("\n"),
                },
            ],
            executeTool: (name, args) => executeSweepTool(name, args, { targets, skillsDir: USER_SKILLS_DIR, agents }),
        });
        decision = result.decision;
        diary.push(`- Maintenance agent: ${result.rounds} round(s), ${result.toolCalls} tool call(s)`);
    } catch (err) {
        diary.push(`- Maintenance call failed: ${err?.message || err}. Will retry next sweep.`);
        const styleFiles = normalizeStoredStyle(targets);
        if (styleFiles) diary.push(`- punctuation cleanup: ${styleFiles} file(s)`);
        appendDreamDiary(diary.join("\n"));
        console.error("tabyBot: dream sweep maintenance failed:", err?.message || err);
        return { ok: false, error: err?.message || String(err), styleFiles };
    }

    const addOps = decision.ops.filter((op) => op?.op === "add");
    const cleanupOps = decision.ops.filter((op) => op?.op !== "add");
    const addResults = applyOps(addOps, { targets });
    const cleanupResults = applyOps(cleanupOps, { targets });
    const skillResults = await applySkillOps(decision.skillOps, { skillsDir: USER_SKILLS_DIR });

    for (const r of [...addResults, ...cleanupResults]) {
        diary.push(`- ${r.ok ? "applied" : "rejected"} ${describeOp(r.op)}: ${r.ok ? r.detail : `rejected: ${r.detail}`}`);
    }
    for (const r of skillResults) {
        diary.push(`- ${r.ok ? "applied" : "rejected"} ${describeSkillOp(r.op)}: ${r.ok ? r.detail : `rejected: ${r.detail}`}`);
    }

    accumulateRoutines(decision.routines, state, { diary, targets });
    const styleFiles = normalizeStoredStyle(targets);
    if (styleFiles) diary.push(`- punctuation cleanup: ${styleFiles} file(s)`);
    if (!decision.ops.length && !decision.skillOps.length) diary.push("- Model returned no ops.");
    if (decision.summary) diary.push(`- summary: ${decision.summary}`);

    state.lastSweepAt = now.toISOString();
    saveDreamingState(state);
    appendDreamDiary(diary.join("\n"));

    const applied = addResults.filter((r) => r.ok).length + cleanupResults.filter((r) => r.ok).length;
    const skillApplied = skillResults.filter((r) => r.ok).length;
    console.log(
        `tabyBot: dream sweep done. ${candidates.length} candidates, ${applied} memory op(s), ${skillApplied} skill op(s), ${styleFiles} style file(s)`,
    );
    return { ok: true, candidates: candidates.length, applied, skillApplied, styleFiles };
}
