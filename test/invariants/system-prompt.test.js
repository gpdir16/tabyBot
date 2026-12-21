import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { VOLATILE_PROMPT_SECTIONS } from "../../codes/lib/agent/prompt-sections.js";
import { buildEnvironmentPromptVars, buildRuntimeInfoLine } from "../../codes/lib/agent/system-prompt.js";
import { buildGenerationPolicyVars } from "../../codes/lib/user-settings.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const TEMPLATE_PATH = path.join(ROOT, "codes/lib/prompts/system.txt");

// codes/lib/agent/context.js의 vars 객체가 직접 만드는 키.
// 새 플레이스홀더를 추가하고 여기와 context.js를 함께 고치지 않으면 테스트가 실패한다.
const CONTEXT_LOCAL_KEYS = [
    "FILESYSTEM_BLOCK",
    "SKILLS_LIST",
    "SECRETS_LIST",
    "RUNTIME_INFO",
    "MEMORY",
    "AGENT_MEMORY_PATH",
    "AGENT_IDENTITY",
    "AGENT_PERSONA",
    "AGENT_MEMORY",
    "PEER_AGENTS",
    "PAST_SESSIONS_LIST",
    "TODO_LIST",
    "TODO_SUGGEST_LIST",
    "SCHEDULE_JOBS",
];

function templatePlaceholders() {
    const template = fs.readFileSync(TEMPLATE_PATH, "utf8");
    return [...new Set([...template.matchAll(/\{\{([A-Z][A-Z0-9_]*)\}\}/g)].map((m) => m[1]))];
}

test("K1: 템플릿의 모든 플레이스홀더가 제공된다", () => {
    const provided = new Set([
        ...Object.keys(buildEnvironmentPromptVars()),
        ...Object.keys(buildGenerationPolicyVars({})),
        ...VOLATILE_PROMPT_SECTIONS.map(({ key }) => key),
        ...CONTEXT_LOCAL_KEYS,
    ]);
    const missing = templatePlaceholders().filter((key) => !provided.has(key));
    assert.deepEqual(missing, [], `제공되지 않는 플레이스홀더: ${missing.join(", ")}`);
});

test("K1: 제공 목록에만 있고 템플릿에 없는 키는 없다", () => {
    const placeholders = new Set(templatePlaceholders());
    const provided = new Set([
        ...Object.keys(buildEnvironmentPromptVars()),
        ...Object.keys(buildGenerationPolicyVars({})),
        ...VOLATILE_PROMPT_SECTIONS.map(({ key }) => key),
        ...CONTEXT_LOCAL_KEYS,
    ]);
    const orphans = [...provided].filter((key) => !placeholders.has(key));
    assert.deepEqual(orphans, [], `템플릿에 없는 키: ${orphans.join(", ")}`);
});

test("불변 조건: 긴 리포트는 채팅에 요약하고 전체 .md 파일을 첨부합니다", () => {
    const template = fs.readFileSync(TEMPLATE_PATH, "utf8");
    const replyFormat = template.split("## Language & format\n")[1]?.split("\n## ")[0] ?? "";
    assert.match(
        replyFormat,
        /^- For a long report or other long-form deliverable, .*complete document to a `\.md` file and attach it with `send_file`.*In chat, give only a short summary/m,
    );
});

test("불변 조건: 시스템 프롬프트가 가운뎃점, 화살표, 굵게, 끝맺음 제안을 금지하고 런타임 줄에도 가운뎃점을 쓰지 않는다", () => {
    const template = fs.readFileSync(TEMPLATE_PATH, "utf8");
    assert.match(template, /가운뎃점\(·\)으로 낱말을 잇지 않습니다/);
    assert.match(template, /화살표\(→\)나 빗금\(\/\)으로 단계를 잇지 않고/);
    assert.match(template, /이름, 숫자, 라벨을 굵게 만들지 않습니다/);
    assert.match(template, /같은 라벨 아래 목록으로 늘어놓지 않습니다/);
    assert.match(template, /끝마다 "필요하시면 말씀해 주세요" 같은 제안을 붙이지 않습니다/);
    assert.match(template, /Do not use middle dots \(·\) or chain steps/);
    assert.match(template, /Use bold only for a warning/);
    const line = buildRuntimeInfoLine({ language: "ko", model: "m", sessionKey: "s", agentId: "a", channel: "c" });
    assert.equal(line.includes("·"), false, line);
});

test("K4: 고정 접두부가 템플릿의 90% 이상을 차지한다", () => {
    const template = fs.readFileSync(TEMPLATE_PATH, "utf8");
    const firstVolatile = template.indexOf("{{WORKING_STYLE_POLICY}}");
    assert.ok(firstVolatile > 0, "가변 절이 템플릿에 있어야 한다");
    const ratio = firstVolatile / template.length;
    assert.ok(ratio >= 0.9, `고정 접두부 비율 ${(ratio * 100).toFixed(1)}%`);
});

test("K4: 가변 절은 템플릿에서 고정 접두부 뒤에 모여 있다", () => {
    const template = fs.readFileSync(TEMPLATE_PATH, "utf8");
    const firstVolatile = template.indexOf("{{WORKING_STYLE_POLICY}}");
    for (const { key } of VOLATILE_PROMPT_SECTIONS) {
        const at = template.indexOf(`{{${key}}}`);
        assert.ok(at >= 0, `가변 절 ${key}가 템플릿에 없다`);
        assert.ok(at >= firstVolatile, `가변 절 ${key}가 고정 접두부보다 앞에 있다`);
    }
});

test("K2: 가변 절은 등록된 항목만 가변으로 취급된다", () => {
    // prompt-state는 VOLATILE_PROMPT_SECTIONS에 등록된 키만 base에 고정한다.
    const registered = new Set(VOLATILE_PROMPT_SECTIONS.map(({ key }) => key));
    for (const key of ["FILESYSTEM_BLOCK", "AUTONOMY_LINE", "WORKSPACE_PATHS_HINT", "MEMORY_PATH", "SKILLS_DIR"]) {
        assert.equal(registered.has(key), false, `${key}는 경로/환경 값이라 가변이 아니어야 한다`);
    }
});

test("K2: 볼류타일 절은 제목이 있고 서로 겹치지 않는다", () => {
    const keys = VOLATILE_PROMPT_SECTIONS.map(({ key }) => key);
    const titles = VOLATILE_PROMPT_SECTIONS.map(({ title }) => title);
    assert.equal(new Set(keys).size, keys.length, "키 중복");
    assert.equal(new Set(titles).size, titles.length, "제목 중복");
    for (const title of titles) assert.ok(title.trim().length > 0);
});
