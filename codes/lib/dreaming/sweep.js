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
import { applySkillOps, buildSkillPrompt, describeSkillOp, removeOrphanSkillDirs } from "./skills.js";
import { appendDreamDiary, loadDreamingState, saveDreamingState } from "./state.js";

const PER_FILE_CHAR_CAP = 6000;
const TOTAL_CHAR_CAP = 24000;
const MEMORY_INPUT_CAP = 40000;
const AGENT_MEMORY_INPUT_CAP = 20000;
const MAX_SESSION_FILES = 200;
const MAX_CLEANUP_DEFAULT = 10;
const ROUTINE_WATCH_STALE_MS = 14 * 24 * 3600 * 1000;
const ROUTINE_PROMOTE_DAYS = 3;
const ROUTINE_PROMOTE_CAP = 2;

function sweptAgents() {
    return listAgents().filter(agentBackgroundEnabled);
}

function readText(filePath, cap) {
    try {
        const text = fs.readFileSync(filePath, "utf8");
        return text.length > cap ? `${text.slice(0, cap)}\n\n...[truncated]...` : text;
    } catch {
        return "";
    }
}

function readFull(filePath) {
    try {
        return fs.readFileSync(filePath, "utf8");
    } catch {
        return "";
    }
}

function truncate(text, cap) {
    return text.length > cap ? `${text.slice(0, cap)}\n\n...[truncated]...` : text;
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
    const targets = [{ target: "shared", label: "memory.md", filePath: SHARED_MEMORY_PATH, cap: MEMORY_INPUT_CAP }];
    for (const agent of sweptAgents()) {
        targets.push({
            target: agent.id,
            label: `${agent.id}/memory.md`,
            filePath: agentMemoryPath(agent.id),
            cap: AGENT_MEMORY_INPUT_CAP,
        });
    }
    return targets;
}

function formatMemorySections(targets) {
    const parts = [];
    for (const t of targets) {
        const body = truncate(readFull(t.filePath), t.cap) || "(empty)";
        const heading =
            t.target === "shared"
                ? `### target "shared" (file "memory.md", basic user facts shared by every agent only)`
                : `### target "${t.target}" (private memory, file "memory.md", only this agent's context)`;
        parts.push(`${heading}\n\n${body}`);
    }
    return parts.join("\n\n");
}

function formatCandidates(candidates) {
    if (!candidates.length) return "(none)";
    return candidates.map((c, i) => `#${i + 1} [${c.agentName}/${c.session} ${c.at || ""}] ${c.role}: ${c.text}`).join("\n\n");
}

const DEEP_SYSTEM = `You are the memory and skill maintenance pass of a personal AI assistant. This is a "dream" sweep that runs on a schedule, outside any live conversation.

You receive:
1. CURRENT MEMORY: the durable memory files injected into future sessions: one shared file for basic user facts and one private memory.md per agent.
2. SKILLS: the user's skills. Each entry has the slug, last update date, and description. The full text of some skills is included this run, rotating across runs.
3. CANDIDATES: conversation lines produced since the last sweep (user and assistant messages only). This can be empty.

Maintain memory and skills: keep what matters, move misplaced entries to the right scope, remove expired or unneeded entries, and merge duplicates. Return a JSON object:
{"ops":[{"op":"add"|"replace"|"remove"|"move","target":"shared"|"<agentId>","to":"<destination target for move>","section":"<heading without ##>","find":"<exact existing substring>","text":"declarative fact","reason":"why"}],"skillOps":[{"op":"remove"|"replace"|"append","skill":"<slug>","find":"<exact existing substring for replace>","text":"...","reason":"why"}],"routines":[{"target":"<agentId>","key":"<slug>","text":"<activity>, usually around <HH:MM> local","day":"<YYYY-MM-DD of that candidate>"}],"summary":"<one line>"}

Memory scopes (enforce every run):
- target "shared" holds ONLY basic user facts every agent needs: name/identity, age range, region, school or occupation, reply language and tone, stable communication and collaboration preferences, and long-term interests or fields the user is learning. Never put one agent's work there.
- target "<agentId>" holds only that agent's private context: projects, tasks, schedules, holdings, watchlists, devices, workspaces, tools, decisions, and references.
- "## Routines" belongs in the observing agent's private memory, never in "shared".
- Scope audit (do this even when CANDIDATES is empty): scan every file. When an entry is in the wrong scope, emit one move op: {"op":"move","target":"<wrong>","to":"<correct>","section":"<heading>","find":"<exact existing substring>","text":"<full fact text>","reason":"wrong scope"}. Do not leave a copy behind or duplicate the fact.

Adding:
- Promote only what still matters in a week: stable user facts, preferences, corrections, decisions, durable project context. Skip small talk, one-off task details, anything secret-shaped.
- Write declarative facts ("User prefers concise replies"), never self-instructions ("Always reply concisely").
- Routines are recurring time-anchored user patterns ("studies Japanese around 21:00"). If the user explicitly stated it as a routine, "add" it under "## Routines" of the observing agent's memory (never "shared", or every agent would nudge it). Format: "- <activity>, usually around <HH:MM> local". If you only OBSERVED it in candidates, do NOT write memory; emit it in "routines" instead. Sightings accumulate across sweeps and auto-promote after 3 separate days. Remove "## Routines" entries the user clearly dropped.

Expired and unnecessary cleanup (do this even when CANDIDATES is empty):
- Today's date and timezone are in the user message. Judge dates against them. Remove or replace entries that expired or stopped being needed: past exams, appointments, bookings, trips, deadlines, reminders, and temporary plans; finished one-off tasks and their paths or links; resolved incidents; abandoned projects; outdated snapshots; links, offers, and promotions that ended.
- Merge duplicates and near-duplicates into one entry. Replace contradictions with the newest fact. Delete entries the user corrected or dropped.
- Keep stable user facts, preferences, ongoing commitments, future deadlines, and decisions whose reason would be costly to rediscover. Prefer the existing wording when it is still accurate.
- Never keep secrets, passwords, tokens, or one-time codes in memory. Delete them without copying them anywhere.
- Use replace, remove, or move instead of adding a second copy.

Skills:
- Keep user skills that hold a reusable procedure. Remove unused, obsolete, or duplicate/overlapping skills; merge the useful part into one skill before removing the other. Update stale instructions or descriptions with replace or append instead of keeping two copies.
- A skill's "replace" needs "find" occurring exactly once in its SKILL.md; "append" adds text at the end; "remove" deletes the skill folder. Edit only user skills shown in SKILLS; never edit built-in or shared skills.

Scope and safety:
- "add" appends "- <text>" under the "## <section>" heading (created if missing). "replace" and "remove" require "find": a substring that occurs EXACTLY ONCE in the target file. Copy it verbatim from CURRENT MEMORY.
- "move" removes "find" from "target" and appends "- <text>" under "## <section>" (or "## General") in "to". "target" and "to" must differ; "find" must occur exactly once.
- Never touch the "## Setup" section.

Limits:
- At most {{MAX_ADDS}} add ops. At most {{MAX_CLEANUPS}} cleanup ops in total (memory replace/remove/move plus all skillOps). Ops beyond a limit are rejected.
- Zero ops is a valid, common result. Do not invent memories to justify the run.
- Respond with JSON only. No prose, no code fences.`;

const CLEANUP_SYSTEM = `You are cleaning the part of a memory file that was cut off by the normal prompt window. Return a JSON object:
{"ops":[{"op":"replace"|"remove","target":"<target>","find":"<exact substring occurring once below>","text":"replacement text for replace","reason":"why"}]}

Remove or replace entries that expired or are no longer needed: past exams, appointments, bookings, trips, deadlines, reminders, and temporary plans; finished one-off tasks and their paths or links; resolved incidents; items superseded or contradicted by a newer entry; duplicates; details of past events that no longer affect future conversation. Never keep secrets, passwords, tokens, or one-time codes.
Keep stable user facts, preferences, ongoing commitments, future deadlines, and decisions whose reason would be costly to rediscover.
Never touch the "## Setup" section. Do not add facts. Zero ops is a valid result. Respond with JSON only.`;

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

export function applyOps(ops, { maxOps, targets }) {
    const results = [];
    const contents = new Map();
    let applied = 0;

    const loadContent = (filePath) => {
        if (!contents.has(filePath)) contents.set(filePath, fs.existsSync(filePath) ? fs.readFileSync(filePath, "utf8") : "");
        return contents.get(filePath);
    };

    for (const op of Array.isArray(ops) ? ops : []) {
        if (applied >= maxOps) {
            results.push({ op, ok: false, detail: `over per-run cap (${maxOps})` });
            continue;
        }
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
            applied += 1;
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
        applied += 1;
        results.push({ op, ok: true, detail: target.label });
    }

    return results;
}

function splitSections(text) {
    const starts = [...text.matchAll(/^##\s/gm)].map((match) => match.index);
    if (!starts.length) return [{ start: 0, end: text.length }];
    const out = [];
    if (starts[0] > 0) out.push({ start: 0, end: starts[0] });
    for (let i = 0; i < starts.length; i++) {
        out.push({ start: starts[i], end: i + 1 < starts.length ? starts[i + 1] : text.length });
    }
    return out;
}

function splitByLines(text, cap) {
    const out = [];
    let current = "";
    for (const line of text.split("\n")) {
        const next = current ? `${current}\n${line}` : line;
        if (next.length > cap && current) {
            out.push(current);
            current = line;
        } else {
            current = next;
        }
        while (current.length > cap) {
            out.push(current.slice(0, cap));
            current = current.slice(cap);
        }
    }
    if (current) out.push(current);
    return out;
}

export function tailChunks(content, cap) {
    const text = String(content || "");
    if (!text || !(cap > 0) || text.length <= cap) return [];
    const parts = [];
    for (const bounds of splitSections(text)) {
        if (bounds.end <= cap) continue;
        const start = Math.max(bounds.start, cap);
        parts.push(text.slice(start, bounds.end));
    }
    const chunks = [];
    let current = "";
    for (const part of parts) {
        const pieces = part.length > cap ? splitByLines(part, cap) : [part];
        for (const piece of pieces) {
            if (!current) {
                current = piece;
                continue;
            }
            if (current.length + 1 + piece.length <= cap) {
                current = `${current}\n${piece}`;
                continue;
            }
            chunks.push(current);
            current = piece;
        }
    }
    if (current) chunks.push(current);
    return chunks;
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

        const memText = readText(agentMemoryPath(target), AGENT_MEMORY_INPUT_CAP).toLowerCase();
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

    for (const op of promotions.slice(0, ROUTINE_PROMOTE_CAP)) {
        const results = applyOps([op], { maxOps: 1, targets });
        const r = results[0];
        diary.push(
            `- ${r?.ok ? "promoted routine" : "routine rejected"} ${describeOp(r?.op || op)}${r?.ok ? "" : `: ${r?.detail || "apply failed"}`}`,
        );
    }
    return promotions.length;
}

async function cleanupTails({ llm, targets, today, budget, diary }) {
    let applied = 0;
    for (const target of targets) {
        if (applied >= budget) break;
        const full = readFull(target.filePath);
        if (full.length <= target.cap) continue;
        const chunks = tailChunks(full, target.cap);
        for (const chunk of chunks) {
            if (applied >= budget) break;
            let response;
            try {
                response = await llm.complete({
                    messages: [
                        { role: "system", content: CLEANUP_SYSTEM },
                        {
                            role: "user",
                            content: `Today: ${today}\nTarget "${target.target}"\n\n${chunk}\n\nReturn JSON only.`,
                        },
                    ],
                    tool_choice: "none",
                });
            } catch (err) {
                diary.push(`- tail cleanup call failed for ${target.label}: ${err?.message || err}`);
                continue;
            }
            let decision;
            try {
                decision = parseDecision(response.choices?.[0]?.message?.content);
            } catch (err) {
                diary.push(`- tail cleanup parse failed for ${target.label}: ${err?.message || err}`);
                continue;
            }
            const ops = decision.ops.filter((op) => op?.op === "replace" || op?.op === "remove").map((op) => ({ ...op, target: target.target }));
            const results = applyOps(ops, { maxOps: budget - applied, targets });
            for (const r of results) {
                diary.push(`- tail ${r.ok ? "applied" : "rejected"} ${describeOp(r.op)}: ${r.ok ? r.detail : `rejected: ${r.detail}`}`);
                if (r.ok) applied += 1;
            }
        }
    }
    return applied;
}

export async function runDreamSweep({ trigger = "cron" } = {}) {
    const cfg = getDreamingConfig();
    const timeZone = isValidTimeZone(cfg.timezone) ? cfg.timezone : defaultTimeZone();
    const now = new Date();
    const today = localDateKey(now, timeZone);
    const maxAdds = Number.isFinite(cfg.maxOpsPerRun) ? cfg.maxOpsPerRun : 5;
    const maxCleanups = Number.isFinite(cfg.maxCleanupPerRun) ? cfg.maxCleanupPerRun : MAX_CLEANUP_DEFAULT;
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
    const skills = buildSkillPrompt({ skillsDir: USER_SKILLS_DIR, cursor: String(state.skillCursor || "") });
    const systemPrompt = DEEP_SYSTEM.replace("{{MAX_ADDS}}", String(maxAdds)).replace("{{MAX_CLEANUPS}}", String(maxCleanups));

    let llm;
    let decision;
    try {
        llm = await createLlmClient();
        const response = await llm.complete({
            messages: [
                { role: "system", content: systemPrompt },
                {
                    role: "user",
                    content: [
                        `Today: ${today} (${timeZone})`,
                        "",
                        "## CURRENT MEMORY",
                        "",
                        formatMemorySections(targets),
                        "",
                        skills.text,
                        "",
                        "## CANDIDATES",
                        "",
                        formatCandidates(candidates),
                        "",
                        "Return JSON only.",
                    ].join("\n"),
                },
            ],
            tool_choice: "none",
        });
        decision = parseDecision(response.choices?.[0]?.message?.content);
    } catch (err) {
        diary.push(`- Maintenance call failed: ${err?.message || err}. Will retry next sweep.`);
        appendDreamDiary(diary.join("\n"));
        console.error("tabyBot: dream sweep maintenance failed:", err?.message || err);
        return { ok: false, error: err?.message || String(err) };
    }

    const addOps = decision.ops.filter((op) => op?.op === "add");
    const cleanupOps = decision.ops.filter((op) => op?.op !== "add");
    const addResults = applyOps(addOps, { maxOps: maxAdds, targets });
    let cleanupLeft = maxCleanups;
    const cleanupResults = applyOps(cleanupOps, { maxOps: cleanupLeft, targets });
    cleanupLeft -= cleanupResults.filter((r) => r.ok).length;
    const skillResults = await applySkillOps(decision.skillOps, { skillsDir: USER_SKILLS_DIR, maxOps: cleanupLeft });
    cleanupLeft -= skillResults.filter((r) => r.ok).length;

    for (const r of [...addResults, ...cleanupResults]) {
        diary.push(`- ${r.ok ? "applied" : "rejected"} ${describeOp(r.op)}: ${r.ok ? r.detail : `rejected: ${r.detail}`}`);
    }
    for (const r of skillResults) {
        diary.push(`- ${r.ok ? "applied" : "rejected"} ${describeSkillOp(r.op)}: ${r.ok ? r.detail : `rejected: ${r.detail}`}`);
    }

    let tailApplied = 0;
    if (cleanupLeft > 0) {
        tailApplied = await cleanupTails({ llm, targets, today, budget: cleanupLeft, diary });
    }

    accumulateRoutines(decision.routines, state, { diary, targets });
    if (!decision.ops.length && !decision.skillOps.length) diary.push("- Model returned no ops.");
    if (decision.summary) diary.push(`- summary: ${decision.summary}`);

    state.lastSweepAt = now.toISOString();
    state.skillCursor = skills.cursor;
    saveDreamingState(state);
    appendDreamDiary(diary.join("\n"));

    const applied = addResults.filter((r) => r.ok).length + cleanupResults.filter((r) => r.ok).length;
    const skillApplied = skillResults.filter((r) => r.ok).length;
    console.log(
        `tabyBot: dream sweep done. ${candidates.length} candidates, ${applied} memory op(s), ${skillApplied} skill op(s), ${tailApplied} tail op(s)`,
    );
    return { ok: true, candidates: candidates.length, applied, skillApplied, tailApplied };
}
