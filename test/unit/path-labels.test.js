import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import {
    filePatchDescription,
    filePathParamDescription,
    fileReadDescription,
    mcpConfigEditHint,
    mcpConfigPath,
    memoryFilePath,
    renderSkillContent,
    sendFileDescription,
    skillsDirPath,
    terminalCwdParamDescription,
    terminalRunDescription,
} from "../../codes/lib/path-labels.js";
import { isDockerRuntime } from "../../codes/lib/runtime.js";
import { AGENTS_DIR, USER_DIR } from "../../codes/lib/paths.js";

// USER_DIR은 세션에서 고정이라 기대값을 직접 비교하지 않고, 경로가 USER_DIR 아래인지 구조로 확인한다.

test("경로 빌더는 새 저장 구조 경로를 준다", () => {
    assert.equal(memoryFilePath(), path.join(AGENTS_DIR, "memory.md"));
    assert.equal(mcpConfigPath(), path.join(USER_DIR, "system", "config", "mcp.json"));
    assert.equal(skillsDirPath(), path.join(USER_DIR, "skills"));
});

test("경로 빌더는 파일 이름이 정확하다", () => {
    assert.ok(memoryFilePath().endsWith(`${path.sep}memory.md`));
    assert.ok(mcpConfigPath().endsWith(`${path.sep}system${path.sep}config${path.sep}mcp.json`));
    assert.ok(skillsDirPath().endsWith(`${path.sep}skills`));
});

test("경로 빌더는 절대 경로이고 USER_DIR을 포함한다", () => {
    for (const value of [memoryFilePath(), mcpConfigPath(), skillsDirPath()]) {
        assert.ok(path.isAbsolute(value), value);
        assert.ok(value.startsWith(`${USER_DIR}${path.sep}`), `${value} 가 ${USER_DIR} 아래가 아니다`);
    }
});

test("경로 빌더는 호출마다 같은 값", () => {
    for (const fn of [memoryFilePath, mcpConfigPath, skillsDirPath]) {
        assert.equal(fn(), fn());
    }
});

// ── 도구 설명 ───────────────────────────────────────────

test("terminalRunDescription: 런타임에 따라 문구가 다르고 workspace를 안내한다", () => {
    const text = terminalRunDescription();
    assert.ok(text.includes("this agent's workspace"), text);
    const docker = isDockerRuntime();
    assert.equal(text.includes("inside the Docker container"), docker, `docker=${docker}`);
    assert.equal(text.includes("on the host machine"), !docker, `docker=${docker}`);
});

test("terminalCwdParamDescription: 기본 cwd를 workspace로 알려준다", () => {
    assert.equal(terminalCwdParamDescription(), "Working directory (default: this agent's workspace)");
});

test("fileReadDescription: 이미지 형식과 workspace 경로 규칙을 언급한다", () => {
    const text = fileReadDescription();
    assert.ok(text.includes("png/jpg/webp/gif"), text);
    assert.ok(text.includes("this agent's workspace"), text);
    assert.ok(text.includes("50%"), text);
});

test("filePatchDescription: 파일을 먼저 읽으라는 계약을 담는다", () => {
    const text = filePatchDescription();
    assert.ok(text.includes("Call file_read on the same path in this turn first"), text);
    assert.ok(text.includes("this agent's workspace"), text);
});

test("filePathParamDescription: 필수 항목임을 밝힌다", () => {
    const text = filePathParamDescription();
    assert.ok(text.startsWith("Required."), text);
    assert.ok(text.includes("this agent's workspace"), text);
});

test("sendFileDescription: 크기 상한과 workspace 기본값을 알려준다", () => {
    const text = sendFileDescription();
    assert.ok(text.includes("1 GB"), text);
    assert.ok(text.includes("this agent's workspace"), text);
});

test("mcpConfigEditHint: 서버 이름과 mcp 도구 사용을 안내한다", () => {
    assert.equal(
        mcpConfigEditHint("github"),
        "MCP server not connected: github. Check or update it with the mcp tools; it loads on the next message.",
    );
});

test("불변 조건: 모든 설명은 비어 있지 않고 workspace 또는 도구 안내를 담는다", () => {
    const texts = [
        terminalRunDescription(),
        terminalCwdParamDescription(),
        fileReadDescription(),
        filePatchDescription(),
        filePathParamDescription(),
        sendFileDescription(),
        mcpConfigEditHint("x"),
    ];
    for (const text of texts) {
        assert.ok(text.trim().length > 0);
    }
    for (const text of texts.slice(0, 6)) assert.ok(text.includes("workspace"), text);
    assert.ok(texts[6].includes("mcp tools"), texts[6]);
});

test("불변 조건: 설명은 줄바꿈을 포함하지 않는다", () => {
    for (const text of [terminalRunDescription(), fileReadDescription(), filePatchDescription(), sendFileDescription()]) {
        assert.ok(!text.includes("\n"), text);
    }
});

test("불변 조건: 도구 설명에 내부 system 경로를 노출하지 않는다", () => {
    for (const text of [
        terminalRunDescription(),
        terminalCwdParamDescription(),
        fileReadDescription(),
        filePatchDescription(),
        filePathParamDescription(),
        sendFileDescription(),
        mcpConfigEditHint("x"),
    ]) {
        assert.equal(text.includes(`${path.sep}system${path.sep}`), false, text);
    }
});

// ── renderSkillContent ─────────────────────────────────

test("renderSkillContent: 알려진 플레이스홀더를 실제 경로로 바꾼다", () => {
    assert.equal(renderSkillContent("{{MEMORY_PATH}}"), memoryFilePath());
    assert.equal(renderSkillContent("{{MCP_CONFIG_PATH}}"), mcpConfigPath());
    assert.equal(renderSkillContent("{{SKILLS_DIR}}"), skillsDirPath());
    assert.equal(renderSkillContent("{{USER_DIR}}"), USER_DIR);
});

test("renderSkillContent: 모르는 플레이스홀더는 그대로 둔다", () => {
    assert.equal(renderSkillContent("{{UNKNOWN_KEY}}"), "{{UNKNOWN_KEY}}");
    assert.equal(renderSkillContent("{{lowercase}}"), "{{lowercase}}");
    assert.equal(renderSkillContent("{{}}"), "{{}}");
});

test("renderSkillContent: 옛 /app 경로는 치환하지 않는다", () => {
    assert.equal(renderSkillContent("/app/user/memory.md"), "/app/user/memory.md");
    assert.equal(renderSkillContent("/app/user/skills"), "/app/user/skills");
});

test("renderSkillContent: 빈 입력과 비문자열은 그대로", () => {
    assert.equal(renderSkillContent(""), "");
    assert.equal(renderSkillContent(null), null);
    assert.equal(renderSkillContent(undefined), undefined);
    assert.equal(renderSkillContent(42), 42);
});

test("renderSkillContent: 플레이스홀더는 바꾸고 옛 경로는 그대로 둔다", () => {
    const out = renderSkillContent("메모리: {{MEMORY_PATH}}, 옛 경로: /app/user/skills");
    assert.equal(out, `메모리: ${memoryFilePath()}, 옛 경로: /app/user/skills`);
});

test("불변 조건: 알려진 플레이스홀더는 결과에 남지 않는다", () => {
    const known = ["USER_DIR", "CODES_DIR", "SKILLS_DIR", "SYSTEM_SKILLS_DIR", "MEMORY_PATH", "MCP_CONFIG_PATH", "SCHEDULING_PATH"];
    for (const key of known) {
        const out = renderSkillContent(`x {{${key}}} y`);
        assert.ok(!out.includes(`{{${key}}}`), `${key}가 남았다: ${out}`);
        assert.ok(!out.includes("{{"), out);
    }
});

test("불변 조건: 반복 호출은 같은 결과(캐시가 값을 바꾸지 않는다)", () => {
    const input = "{{USER_DIR}} 와 /app/user";
    const first = renderSkillContent(input);
    assert.equal(first, `${USER_DIR} 와 /app/user`);
    for (let i = 0; i < 5; i++) assert.equal(renderSkillContent(input), first);
});
