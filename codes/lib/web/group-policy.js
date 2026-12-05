export const MAX_ROUNDS = 3;
export const MAX_MESSAGES = 10;
export const CATCH_UP_MAX_CHARS = 32_000;
export const CATCH_UP_MAX_LINE_CHARS = 8_000;
export const FIRST_CATCH_UP_TURNS = 20;
const PERSONA_SNIPPET_CHARS = 160;

const EVERYONE = new Set(["all", "everyone"]);

function stripQuoted(text) {
    return String(text || "")
        .replace(/```[\s\S]*?(```|$)/g, " ")
        .replace(/`[^`\n]*`/g, " ")
        .split("\n")
        .filter((line) => !/^\s*>/.test(line))
        .join("\n")
        .replace(/"[^"\n]*"|“[^”\n]*”|「[^」\n]*」/g, " ");
}

function findMention(lower, needle) {
    let i = lower.indexOf(needle);
    while (i !== -1) {
        const before = i > 0 ? lower[i - 1] : "";
        const after = lower.slice(i + needle.length, i + needle.length + 1);
        if (!/[\p{L}\p{N}_]/u.test(before) && !/[\p{L}\p{N}_]/u.test(after)) return i;
        i = lower.indexOf(needle, i + 1);
    }
    return -1;
}

export function parseMentions(text, members) {
    const body = stripQuoted(text);
    if (!body.includes("@")) return { uuids: [], everyone: false };
    let lower = body.toLowerCase();
    const hits = [];
    const sorted = [...members].filter((m) => m.name).sort((a, b) => b.name.length - a.name.length);
    for (const { uuid, name } of sorted) {
        const needle = `@${name.toLowerCase()}`;
        const at = findMention(lower, needle);
        if (at === -1) continue;
        hits.push({ uuid, at });
        lower = lower.slice(0, at) + " ".repeat(needle.length) + lower.slice(at + needle.length);
    }
    let everyone = false;
    for (const word of EVERYONE) if (findMention(lower, `@${word}`) !== -1) everyone = true;
    hits.sort((a, b) => a.at - b.at);
    return { uuids: [...new Set(hits.map((h) => h.uuid))], everyone };
}

export function rotate(list, round) {
    if (!list.length) return [];
    const k = round % list.length;
    return [...list.slice(k), ...list.slice(0, k)];
}

export function firstRound(text, members) {
    const memberUuids = members.map((m) => m.uuid);
    const { uuids, everyone } = parseMentions(text, members);
    if (everyone || !uuids.length) return { responders: memberUuids, addressed: everyone ? memberUuids : [] };
    return { responders: uuids, addressed: uuids };
}

export function newDiscussion({ responders, addressed }) {
    return {
        round: 0,
        queue: [...responders],
        addressed: new Set(addressed),
        spoke: [],
        calls: [],
        spokeThisRound: 0,
        failed: new Set(),
        messages: 0,
    };
}

export function recordTurn(d, uuid, { visible, text = "", members }) {
    if (!visible) return;
    d.messages += 1;
    d.spokeThisRound += 1;
    d.spoke.push(uuid);
    const at = d.spoke.length;
    const { uuids, everyone } = parseMentions(text, members);
    const targets = everyone ? members.map((m) => m.uuid) : uuids;
    for (const to of targets) if (to !== uuid) d.calls.push({ from: uuid, to, at });
}

export function pendingCalls(d) {
    const out = [];
    for (const call of d.calls) {
        if (d.failed.has(call.to) || out.includes(call.to)) continue;
        if (d.spoke.indexOf(call.to, call.at) === -1) out.push(call.to);
    }
    return out;
}

export function nextRound(d) {
    if (d.messages >= MAX_MESSAGES) return { done: true, reason: "max_messages", capped: pendingCalls(d).length > 0 };
    if (d.spokeThisRound === 0) return { done: true, reason: "settled", capped: false };
    const pending = pendingCalls(d);
    if (!pending.length) return { done: true, reason: "settled", capped: false };
    if (d.round + 1 >= MAX_ROUNDS) return { done: true, reason: "max_rounds", capped: true };
    d.round += 1;
    d.spokeThisRound = 0;
    d.queue = rotate(pending, d.round);
    return { done: false, queue: d.queue };
}

export function mustReply(d, uuid) {
    if (d.addressed.has(uuid) || pendingCalls(d).includes(uuid)) return true;
    return d.round === 0 && d.spokeThisRound === 0 && d.queue.length === 0;
}

export function calledBy(d, uuid) {
    if (d.addressed.has(uuid)) return "user";
    const call = [...d.calls].reverse().find((c) => c.to === uuid);
    return call ? call.from : null;
}

/* ── 차례마다 넘기는 블록 ─────────────────────────────────── */

const CONTROL_OPENERS = /^\s*\[(?=(group chat|tabybot|system|scheduled|automatic|recovery|context|summary)\b)/i;

export function quoteBody(text, maxChars = CATCH_UP_MAX_LINE_CHARS) {
    let body = String(text || "").trim();
    let cut = false;
    if (body.length > maxChars) {
        body = body.slice(0, maxChars);
        cut = true;
    }
    const lines = body.split("\n").map((line) => (CONTROL_OPENERS.test(line) ? line.replace("[", "[quoted ") : line));
    return lines.join("\n    ") + (cut ? " … [truncated]" : "");
}

export function formatLines(entries, maxChars = CATCH_UP_MAX_CHARS) {
    const out = [];
    let used = 0;
    for (let i = entries.length - 1; i >= 0; i -= 1) {
        const e = entries[i];
        const files = (e.files || []).filter(Boolean);
        let line = `${e.who}: ${quoteBody(e.text)}${files.length ? ` [attached: ${files.join(", ")}]` : ""}`;
        if (used + line.length > maxChars) {
            if (out.length) {
                out.unshift(`(${i + 1} earlier message${i ? "s" : ""} omitted)`);
                return out;
            }
            // 첫 줄부터 예산을 넘으면 통째로 버리지 않고 예산에 맞춰 자른다.
            line = maxChars > 1 ? `${line.slice(0, maxChars - 1)}…` : line.slice(0, maxChars);
        }
        out.unshift(line);
        used += line.length + 1;
    }
    return out;
}

function personaSnippet(persona) {
    const line = String(persona || "")
        .split("\n")
        .map((s) => s.trim())
        .find(Boolean);
    if (!line) return "";
    return line.length > PERSONA_SNIPPET_CHARS ? `${line.slice(0, PERSONA_SNIPPET_CHARS)}…` : line;
}

export function catchUpText({ groupName, me, others, lines, caller, mustReply: must }) {
    const roster = others.map((o) => {
        const p = personaSnippet(o.persona);
        return `- ${o.name}${p ? `: ${p}` : ""}`;
    });
    let ask;
    if (caller === "user") ask = "The user addressed you directly. Reply in this room.";
    else if (caller) ask = `${caller} mentioned you and is waiting on you. Reply in this room.`;
    else if (must)
        ask =
            "No one has answered the user yet. Reply in this room. If another member is a better fit to start on this, you may hand it to them with @name and one line on what you need instead of answering it all yourself.";
    else
        ask =
            "No one mentioned you, so you do not have to answer. If another member is a better fit to start on this, leave it to them: reply with ONLY __SILENT__, or hand it to them with @name. Reply yourself only if you are the best fit or you add something new.";
    return [
        `[Group chat: ${groupName}]`,
        `You are ${me.name}. Other members:`,
        ...(roster.length ? roster : ["- (none)"]),
        "",
        "New messages since your last turn (oldest first):",
        ...(lines.length ? lines.map((l) => `  ${l}`) : ["  (none)"]),
        "",
        ask,
    ].join("\n");
}
