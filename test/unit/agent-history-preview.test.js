import assert from "node:assert/strict";
import test from "node:test";
import { lastActivityAtFromTurns, previewSnippetFromTurns, stripMarkdownForPreview } from "../../codes/lib/agent/history/preview.js";

// markdown을 지울 때 코드, 표, 이미지를 자리표시 문자로 바꾼다. 값은 모듈 내부 상수와 같다.
const CODE = "\uE001";
const TABLE = "\uE000";
const IMAGE = "\uE002";

// ── stripMarkdownForPreview ─────────────────────────────

test("stripMarkdownForPreview: 빈 입력", () => {
    assert.equal(stripMarkdownForPreview(""), "");
    assert.equal(stripMarkdownForPreview(null), "");
    assert.equal(stripMarkdownForPreview(undefined), "");
    assert.equal(stripMarkdownForPreview(0), "");
});

test("stripMarkdownForPreview: 펜스 코드 블록은 자리표시로 바뀐다", () => {
    assert.equal(stripMarkdownForPreview("```\ncode\n```"), CODE);
    assert.equal(stripMarkdownForPreview("```js\nconst a = 1;\n```"), CODE);
    assert.equal(stripMarkdownForPreview("앞\n```\ncode\n```\n뒤"), `앞 ${CODE} 뒤`);
});

test("stripMarkdownForPreview: 닫히지 않은 펜스도 처리한다", () => {
    assert.equal(stripMarkdownForPreview("```\ncode"), CODE);
});

test("stripMarkdownForPreview: 인라인 코드는 백틱만 벗긴다", () => {
    assert.equal(stripMarkdownForPreview("`code`"), "code");
    assert.equal(stripMarkdownForPreview("a `b` c"), "a b c");
});

test("stripMarkdownForPreview: 표는 자리표시로 바뀐다", () => {
    const table = ["| a | b |", "| --- | --- |", "| 1 | 2 |"].join("\n");
    assert.equal(stripMarkdownForPreview(table), TABLE);
    assert.equal(stripMarkdownForPreview(`앞\n${table}\n뒤`), `앞 ${TABLE} 뒤`);
});

test("반례: 구분선 없는 파이프 표도 자리표시로 바뀐다", () => {
    const table = ["| 기능 | 요청 수 | 청구액 |", "| 캐시 유지 핑 | 1,517 | $4.05 |"].join("\n");
    assert.equal(stripMarkdownForPreview(table), TABLE);
    assert.equal(stripMarkdownForPreview(`앞\n${table}\n뒤`), `앞 ${TABLE} 뒤`);
});

test("stripMarkdownForPreview: 정렬 표와 파이프 없는 표도 처리한다", () => {
    assert.equal(stripMarkdownForPreview(["| a | b |", "|:---|---:|", "| 1 | 2 |"].join("\n")), TABLE);
    assert.equal(stripMarkdownForPreview(["a | b", "--- | ---", "1 | 2"].join("\n")), TABLE);
});

test("stripMarkdownForPreview: 이미지는 자리표시로 바뀐다", () => {
    assert.equal(stripMarkdownForPreview("![고양이](cat.png)"), IMAGE);
    assert.equal(stripMarkdownForPreview("봐 ![a](b.png) 여기"), `봐 ${IMAGE} 여기`);
});

test("stripMarkdownForPreview: 링크는 텍스트만 남긴다", () => {
    assert.equal(stripMarkdownForPreview("[문서](https://example.com)"), "문서");
    assert.equal(stripMarkdownForPreview("보고 [a](b) 봐"), "보고 a 봐");
});

test("stripMarkdownForPreview: 강조 표기를 벗긴다", () => {
    assert.equal(stripMarkdownForPreview("**bold**"), "bold");
    assert.equal(stripMarkdownForPreview("__bold__"), "bold");
    assert.equal(stripMarkdownForPreview("*italic*"), "italic");
    assert.equal(stripMarkdownForPreview("_italic_"), "italic");
    assert.equal(stripMarkdownForPreview("~~strike~~"), "strike");
    assert.equal(stripMarkdownForPreview("**a** _b_ ~~c~~"), "a b c");
});

test("stripMarkdownForPreview: 제목, 인용, 목록 마커를 지운다", () => {
    assert.equal(stripMarkdownForPreview("# 제목"), "제목");
    assert.equal(stripMarkdownForPreview("### 제목"), "제목");
    assert.equal(stripMarkdownForPreview("> 인용"), "인용");
    assert.equal(stripMarkdownForPreview("- 항목"), "항목");
    assert.equal(stripMarkdownForPreview("* 항목"), "항목");
    assert.equal(stripMarkdownForPreview("+ 항목"), "항목");
    assert.equal(stripMarkdownForPreview("1. 항목"), "항목");
    assert.equal(stripMarkdownForPreview("12. 항목"), "항목");
});

test("stripMarkdownForPreview: 마커는 줄 머리나 공백 뒤에서만 지운다", () => {
    assert.equal(stripMarkdownForPreview("a-b"), "a-b", "단어 중간 하이픈은 유지");
    assert.equal(stripMarkdownForPreview("v1.2.3"), "v1.2.3", "버전 번호는 유지");
    assert.equal(stripMarkdownForPreview("C#언어"), "C#언어");
});

test("stripMarkdownForPreview: 공백을 하나로 접고 앞뒤를 자른다", () => {
    assert.equal(stripMarkdownForPreview("  a \n\n  b\t\tc  "), "a b c");
    assert.equal(stripMarkdownForPreview("\n\n# 제목\n\n본문\n"), "제목 본문");
});

test("stripMarkdownForPreview: 버블 구분자는 미리보기에 남기지 않는다", () => {
    assert.equal(stripMarkdownForPreview("앞<message_break/>뒤"), "앞 뒤");
    assert.equal(stripMarkdownForPreview("앞 <message_break /> 뒤"), "앞 뒤");
});

test("stripMarkdownForPreview: 문자열이 아닌 입력은 문자열로 바꾼다", () => {
    assert.equal(stripMarkdownForPreview(42), "42");
    assert.equal(stripMarkdownForPreview(["a"]), "a");
    assert.equal(stripMarkdownForPreview({}), "[object Object]");
});

test("불변 조건: 결과에 마크다운 마커가 남지 않는다", () => {
    const samples = ["**bold**", "`code`", "[link](x)", "![img](y)", "# heading", "> quote", "- item", "1. item", "~~strike~~", "```\ncode\n```"];
    for (const sample of samples) {
        const out = stripMarkdownForPreview(sample);
        for (const marker of ["**", "`", "](", "#", "~~"]) {
            assert.ok(!out.includes(marker), `${JSON.stringify(sample)} -> ${JSON.stringify(out)} 에 ${marker} 남음`);
        }
    }
});

test("불변 조건: 결과는 앞뒤 공백이 없고 연속 공백이 없다", () => {
    for (const sample of ["  a  b  ", "a\n\nb", "#  a   b", "- a\n- b"]) {
        const out = stripMarkdownForPreview(sample);
        assert.equal(out, out.trim(), JSON.stringify(sample));
        assert.equal(out, out.replace(/\s+/g, " "), JSON.stringify(sample));
    }
});

test("불변 조건: 같은 입력은 같은 출력(상태 없음)", () => {
    const sample = "# 제목\n**굵게** `코드`";
    const first = stripMarkdownForPreview(sample);
    for (let i = 0; i < 5; i++) assert.equal(stripMarkdownForPreview(sample), first);
});

// ── previewSnippetFromTurns ─────────────────────────────

test("previewSnippetFromTurns: 마지막 발화를 고른다", () => {
    const turns = [
        { messages: [{ role: "user", content: "첫 질문" }] },
        {
            messages: [
                { role: "user", content: "둘째 질문" },
                { role: "assistant", content: "답변" },
            ],
        },
    ];
    assert.equal(previewSnippetFromTurns(turns), "답변");
});

test("previewSnippetFromTurns: 빈 입력", () => {
    assert.equal(previewSnippetFromTurns([]), "");
    assert.equal(previewSnippetFromTurns(null), "");
    assert.equal(previewSnippetFromTurns(undefined), "");
    assert.equal(previewSnippetFromTurns([{}]), "");
    assert.equal(previewSnippetFromTurns([{ messages: [] }]), "");
});

test("previewSnippetFromTurns: 120자로 자른다", () => {
    const turns = [{ messages: [{ role: "assistant", content: "a".repeat(200) }] }];
    assert.equal(previewSnippetFromTurns(turns).length, 120);
});

test("previewSnippetFromTurns: 마크다운을 지운 뒤 자른다", () => {
    const turns = [{ messages: [{ role: "assistant", content: `**굵게** 그리고 ${"a".repeat(200)}` }] }];
    const out = previewSnippetFromTurns(turns);
    assert.ok(out.startsWith("굵게 그리고"), out);
    assert.equal(out.length, 120);
});

test("previewSnippetFromTurns: 침묵 표시는 건너뛴다", () => {
    const turns = [
        {
            messages: [
                { role: "assistant", content: "정상 답변" },
                { role: "assistant", content: "__SILENT__" },
            ],
        },
    ];
    assert.equal(previewSnippetFromTurns(turns), "정상 답변");
});

test("previewSnippetFromTurns: 예약 실행 텍스트는 건너뛴다", () => {
    const turns = [
        {
            messages: [
                { role: "user", content: "[tabybot-scheduled] 일일 요약" },
                { role: "user", content: "직접 쓴 질문" },
            ],
        },
    ];
    assert.equal(previewSnippetFromTurns(turns), "직접 쓴 질문");
});

test("previewSnippetFromTurns: 첨부 파일 표기를 잘라낸다", () => {
    const turns = [{ messages: [{ role: "user", content: "이거 봐 [User attached files] report.pdf" }] }];
    assert.equal(previewSnippetFromTurns(turns), "이거 봐");
});

test("previewSnippetFromTurns: 본문이 없으면 첨부 파일 이름을 쓴다", () => {
    const turns = [{ messages: [{ role: "user", content: "", attachments: [{ name: "report.pdf" }] }] }];
    assert.equal(previewSnippetFromTurns(turns), "report.pdf");
});

test("previewSnippetFromTurns: user_say 도구 호출의 마지막 텍스트를 쓴다", () => {
    const turns = [
        {
            messages: [
                {
                    role: "assistant",
                    content: "",
                    tool_calls: [
                        { function: { name: "user_say", arguments: JSON.stringify({ text: "첫 말" }) } },
                        { function: { name: "user_say", arguments: JSON.stringify({ text: "마지막 말" }) } },
                    ],
                },
            ],
        },
    ];
    assert.equal(previewSnippetFromTurns(turns), "마지막 말");
});

test("previewSnippetFromTurns: user_say가 침묵이면 이전 메시지로 돌아간다", () => {
    const turns = [
        {
            messages: [
                { role: "assistant", content: "이전 답변" },
                {
                    role: "assistant",
                    content: "",
                    tool_calls: [{ function: { name: "user_say", arguments: JSON.stringify({ text: "__SILENT__" }) } }],
                },
            ],
        },
    ];
    assert.equal(previewSnippetFromTurns(turns), "이전 답변");
});

test("previewSnippetFromTurns: 깨진 tool_call 인자는 건너뛴다", () => {
    const turns = [
        {
            messages: [
                { role: "assistant", content: "살아남음" },
                { role: "assistant", content: "", tool_calls: [{ function: { name: "user_say", arguments: "{broken" } }] },
            ],
        },
    ];
    assert.equal(previewSnippetFromTurns(turns), "살아남음");
});

test("previewSnippetFromTurns: queue의 마지막 항목을 쓴다", () => {
    const turns = [{ messages: [{ role: "user", content: "", queued: [{ text: "첫 대기" }, { text: "마지막 대기" }] }] }];
    assert.equal(previewSnippetFromTurns(turns), "마지막 대기");
});

test("previewSnippetFromTurns: queue 텍스트가 비면 첨부 이름", () => {
    const turns = [{ messages: [{ role: "user", content: "", queued: [{ text: "", attachments: [{ name: "a.png" }] }] }] }];
    assert.equal(previewSnippetFromTurns(turns), "a.png");
});

test("previewSnippetFromTurns: role이 user/assistant가 아니면 무시한다", () => {
    const turns = [
        {
            messages: [
                { role: "system", content: "시스템" },
                { role: "user", content: "사용자" },
            ],
        },
    ];
    assert.equal(previewSnippetFromTurns(turns), "사용자");
});

// ── lastActivityAtFromTurns ─────────────────────────────

test("lastActivityAtFromTurns: 마지막 메시지의 at", () => {
    const turns = [{ at: "2026-01-01T00:00:00Z", messages: [{ at: "2026-01-02T00:00:00Z" }, { at: "2026-01-03T00:00:00Z" }] }];
    assert.equal(lastActivityAtFromTurns(turns), "2026-01-03T00:00:00Z");
});

test("lastActivityAtFromTurns: 메시지에 at이 없으면 턴의 at", () => {
    const turns = [{ at: "2026-01-01T00:00:00Z", messages: [{}, {}] }];
    assert.equal(lastActivityAtFromTurns(turns), "2026-01-01T00:00:00Z");
});

test("lastActivityAtFromTurns: 뒤에서부터 찾는다", () => {
    const turns = [
        { at: "옛턴", messages: [{ at: "옛메시지" }] },
        { at: "새턴", messages: [{}, {}] },
    ];
    assert.equal(lastActivityAtFromTurns(turns), "새턴");
});

test("lastActivityAtFromTurns: 없으면 빈 문자열", () => {
    assert.equal(lastActivityAtFromTurns([]), "");
    assert.equal(lastActivityAtFromTurns(null), "");
    assert.equal(lastActivityAtFromTurns([{}]), "");
    assert.equal(lastActivityAtFromTurns([{ messages: [{}] }]), "");
});

test("불변 조건: 결과는 turns 안에 실제로 있는 at 값이다", () => {
    const turns = [
        { at: "A", messages: [{ at: "B" }, {}] },
        { at: "C", messages: [{}] },
    ];
    const out = lastActivityAtFromTurns(turns);
    const allowed = new Set(["A", "B", "C"]);
    assert.ok(allowed.has(out), out);
});

test("characterization: assistant 메시지는 예약 표시가 있어도 건너뛰지 않는다", () => {
    const turns = [{ messages: [{ role: "assistant", content: "[tabybot-scheduled] 일일 요약" }] }];
    assert.equal(previewSnippetFromTurns(turns), "[tabybot-scheduled] 일일 요약");
});
