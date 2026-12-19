import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { SYSTEM_SECRETS_DIR } from "../../codes/lib/paths.js";
import { executeFileRead } from "../../codes/lib/tools/file.js";
import { executeSendFileTool } from "../../codes/lib/tools/send-file-tool.js";
import { executeVizTool } from "../../codes/lib/tools/visualization.js";
import { makeTempDir } from "../helpers/fs-fixture.js";

const SECRET_ERROR = "The secret vault files are off limits. Use {{secret:ID}} placeholders instead.";

test("file_read, send_file, viz_create는 비밀 저장소 파일을 거부한다", async () => {
    const secretFile = path.join(SYSTEM_SECRETS_DIR, "secret-key");

    assert.deepEqual(executeFileRead({ path: secretFile }), { error: SECRET_ERROR });
    assert.deepEqual(await executeSendFileTool("send_file", { path: secretFile }), { error: SECRET_ERROR });
    assert.deepEqual(
        executeVizTool("viz_create", {
            template: "decision-tree",
            config: { start: "a", nodes: { a: { type: "leaf", text: "ok" } } },
            output: path.join(SYSTEM_SECRETS_DIR, "viz.html"),
        }),
        { error: SECRET_ERROR },
    );
});

test("viz_create는 템플릿 설정을 치환한 HTML을 쓴다", (t) => {
    const output = path.join(makeTempDir(t), "viz.html");
    const result = executeVizTool("viz_create", {
        template: "decision-tree",
        config: { start: "a", nodes: { a: { type: "leaf", text: "ok" } } },
        output,
    });
    assert.equal(result.ok, true);
    const html = fs.readFileSync(output, "utf8");
    assert.equal(html.includes("__VIZ_CONFIG__"), false);
    assert.equal(html.includes('"start": "a"'), true);
});
