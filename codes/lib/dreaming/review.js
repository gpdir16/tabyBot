import fs from "node:fs";
import path from "node:path";
import { SESSION_DIR } from "../paths.js";
import { skillsDirPath } from "../path-labels.js";
import { agentBackgroundEnabled, getAgentByUuid } from "../agents-store.js";
import { loadChatHistory } from "../agent/chat-history.js";
import { scheduleWork } from "../agent-queue.js";
import { getDreamingConfig, getReviewConfig } from "../self-improvement.js";
import { defaultTimeZone, isValidTimeZone } from "../scheduling/time.js";
import { takeDailySnapshot } from "./backup.js";
import { loadDreamingState, saveDreamingState, appendDreamDiary } from "./state.js";
import { trackTask } from "../web/tasks.js";

const queued = new Set();

function activeSessionInfo(sessionKey) {
    const agent = getAgentByUuid(sessionKey);
    if (!agent?.uuid) return null;
    const root = path.join(SESSION_DIR, agent.uuid);
    const manifestPath = path.join(root, "manifest.json");
    try {
        const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
        const entry = manifest?.sessions?.find((s) => s.id === manifest.activeSessionId);
        return entry?.file ? { id: entry.id, file: path.join(root, entry.file) } : null;
    } catch {
        return null;
    }
}

function buildReviewPrompt({ sessionId, agentId, agentName }) {
    return `You are running a background self-improvement review. The user did not send this message and will never see your reply.

A session by agent "${agentName}" just finished non-trivial work. Its full transcript is session \`${sessionId}\` (agent \`${agentId}\`). Call \`session_read\` with session \`${sessionId}\` and agentId \`${agentId}\` to read the turns (JSON turns with user/assistant messages). Focus on the most recent completed turn(s).

Decide whether the session produced something reusable for future sessions:
- a non-trivial technique or workflow that will recur
- a fix, workaround, or recovery from an error
- an explicit user correction or preference worth codifying

If yes: create or update a skill under \`${skillsDirPath()}/<slug>/SKILL.md\` with YAML frontmatter (name, description) plus concise markdown a future run can follow. Check the Available skills list in your system prompt first, and prefer patching an existing related skill over creating a near-duplicate. Create the directory first (mkdir -p via terminal_run), then write the file.

If the session surfaced a durable user fact or correction not yet in memory, you may also patch the memory files. Keep the scope strict: shared memory.md is only for basic user facts every agent needs (identity, region, school or occupation, reply language and tone, stable communication preferences). Put agent-specific projects, schedules, holdings, tools, and decisions in that agent's private memory, and never duplicate or leave a misplaced entry in the wrong scope. Delete expired or superseded entries instead of adding another copy. Never store secrets, passwords, tokens, or one-time codes in memory. Do not write public facts that an external search can easily recover (news details, market moves, prices, refund policies, public schedules, specs, policies, documentation), even when the user asked about them and you answered. If an existing entry is mostly a public fact or news summary, delete the whole entry even when it mentions that the user asked or what you replied. Keep only a standalone durable user-specific decision, preference, holding, or commitment that still makes sense without the public detail. The same applies to skills: keep reusable procedures and user-specific preferences, delete public prices, limits, refund policies, changelogs, specs, and documentation, and never add them.

If nothing durable surfaced, change nothing. Either way, reply with ONLY __SILENT__.`;
}

async function runSessionReview({ sessionKey, agentId }) {
    const agent = getAgentByUuid(sessionKey);
    const session = activeSessionInfo(sessionKey);
    if (!agent || !session || !fs.existsSync(session.file)) return;

    try {
        const cfg = getDreamingConfig();
        await takeDailySnapshot({ timeZone: isValidTimeZone(cfg.timezone) ? cfg.timezone : defaultTimeZone() });
    } catch (err) {
        console.warn(`tabyBot: session review snapshot failed: ${err?.message || err}`);
    }

    const { runAgent } = await import("../agent/loop.js");
    const result = await runAgent(buildReviewPrompt({ sessionId: session.id, agentId, agentName: agent.name || agentId }), {
        chatId: sessionKey,
        sessionKey: `dream:review:${sessionKey}`,
        agentId,
        persistHistory: false,
        history: [],
        quietEmpty: true,
    });

    const stamp = new Date().toISOString();
    if (result?.error) {
        appendDreamDiary(`## ${stamp} review (${agentId})\n- failed: ${result.errorDetail || result.error}`);
    } else {
        appendDreamDiary(
            `## ${stamp} review (${agentId})\n- reviewed ${path.basename(session.file)}: ${result?.silent ? "no changes reported" : "completed"}`,
        );
    }
}

function reviewName(sessionKey, agentId) {
    return getAgentByUuid(sessionKey)?.name || agentId || "";
}

export function maybeScheduleSessionReview({ sessionKey, agentId, result, automated = false }) {
    // 백그라운드(자동) 턴은 리뷰/학습 대상에서 제외: 체크인·잡이 리뷰를 연쇄 발동시키지 않게 한다.
    if (automated) return;
    if (getReviewConfig().enabled === false) return;
    if (!result || result.error === "stopped_by_user") return;
    if (String(sessionKey || "").startsWith("dream:")) return;
    if (!agentBackgroundEnabled(getAgentByUuid(sessionKey))) return;

    const minToolCalls = Number.isFinite(getReviewConfig().minToolCalls) ? getReviewConfig().minToolCalls : 16;
    if ((result.stats?.toolCallCount || 0) < minToolCalls) return;

    const turns = loadChatHistory(sessionKey);
    const turnAt = turns.at(-1)?.at;
    if (!turnAt) return;

    const state = loadDreamingState();
    if (state.reviews[sessionKey] === turnAt) return;
    if (queued.has(sessionKey)) return;

    state.reviews[sessionKey] = turnAt;
    saveDreamingState(state);
    queued.add(sessionKey);

    scheduleWork(
        "dream",
        () => trackTask("session_review", () => runSessionReview({ sessionKey, agentId }), { name: reviewName(sessionKey, agentId) }),
        {
            sessionKey: `dream:review:${sessionKey}`,
        },
    )
        .catch((err) => console.error("tabyBot: session review failed:", err?.stack || err))
        .finally(() => queued.delete(sessionKey));
}
