import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { SYSTEM_SECRETS_DIR } from "../../codes/lib/paths.js";
import { executeFileRead } from "../../codes/lib/tools/file.js";
import { executeSendFileTool } from "../../codes/lib/tools/send-file-tool.js";
import { executeVizTool } from "../../codes/lib/tools/visualization.js";
import { assertWritable } from "../../codes/lib/web/computer/files-base.js";
import { makeTempDir } from "../helpers/fs-fixture.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

async function secretModules(t) {
    const root = makeTempDir(t, "taby-vault-");
    for (const rel of [
        "lib/load-install-env.js",
        "lib/install-paths.js",
        "lib/paths.js",
        "lib/atomic-file.js",
        "lib/secrets/store.js",
        "lib/secrets/vault.js",
    ]) {
        const dest = path.join(root, "codes", rel);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.copyFileSync(path.join(ROOT, "codes", rel), dest);
    }
    const store = await import(pathToFileURL(path.join(root, "codes/lib/secrets/store.js")).href);
    const vault = await import(pathToFileURL(path.join(root, "codes/lib/secrets/vault.js")).href);
    return { store, vault };
}

test("prepareToolSecrets는 도구 이름과 관계없이 모든 인자 문자열의 시크릿을 치환한다", async (t) => {
    const { store, vault } = await secretModules(t);
    const value = "tok-en-all-42";
    const id = store.createSecret({ name: "All tools", value });
    const placeholder = vault.placeholderFor(id);
    const args = {
        url: `https://example.test/?k=${placeholder}`,
        nested: [placeholder, { text: placeholder }],
        count: 3,
        flag: true,
    };

    const prepared = vault.prepareToolSecrets("browser_navigate", args);

    assert.equal(prepared.error, undefined);
    assert.equal(prepared.env, null);
    assert.deepEqual(prepared.args, {
        url: `https://example.test/?k=${value}`,
        nested: [value, { text: value }],
        count: 3,
        flag: true,
    });
    assert.equal(args.url, `https://example.test/?k=${placeholder}`);
});

test("prepareToolSecrets는 terminal_run의 플레이스홀더를 환경 변수 참조로 바꾼다", async (t) => {
    const { store, vault } = await secretModules(t);
    const value = "tok-terminal-77";
    const id = store.createSecret({ name: "Terminal", value });
    const placeholder = vault.placeholderFor(id);
    const envName = `TABY_SECRET_${id.replaceAll("-", "")}`;

    const prepared = vault.prepareToolSecrets("terminal_run", { command: `curl -H "Authorization: Bearer ${placeholder}"` });

    assert.equal(prepared.args.command, `curl -H "Authorization: Bearer \${${envName}}"`);
    assert.deepEqual(prepared.env, { [envName]: value });
});

test("mcp_add와 mcp_update는 env의 플레이스홀더를 저장된 형태로 유지한다", async (t) => {
    const { store, vault } = await secretModules(t);
    const value = "tok-mcp-91";
    const id = store.createSecret({ name: "MCP", value });
    const placeholder = vault.placeholderFor(id);

    assert.equal(vault.prepareToolSecrets("mcp_add", { name: "srv", command: "node", env: { TOKEN: placeholder } }).args.env.TOKEN, placeholder);
    assert.equal(vault.prepareToolSecrets("mcp_update", { name: "srv", env: { TOKEN: placeholder } }).args.env.TOKEN, placeholder);
    assert.equal(vault.fillSecretPlaceholders(placeholder), value);
});

test("모르는 시크릿 플레이스홀더는 오류와 사용 가능한 시크릿 목록을 돌려준다", async (t) => {
    const { store, vault } = await secretModules(t);
    store.createSecret({ name: "Known", value: "known-value-123" });
    const missing = crypto.randomUUID();

    const prepared = vault.prepareToolSecrets("todo_add", { text: `{{secret:${missing}}}` });

    assert.match(prepared.error, new RegExp(missing));
    assert.match(prepared.error, /Available secrets: /);
    assert.match(prepared.error, /Known/);
});

test("redactDeep는 공개 시크릿과 내부 시크릿을 모든 변형에서 가린다", async (t) => {
    const { store, vault } = await secretModules(t);
    const value = 's3cr3t "quoted"\nline/+=&';
    const id = store.createSecret({ name: "Mask", value });
    const placeholder = vault.placeholderFor(id);
    const internalValue = "sk-internal-MASK-987654321";
    const internalId = store.createInternalSecret(internalValue);
    const internalPlaceholder = vault.placeholderFor(internalId);

    const result = vault.redactDeep({
        raw: `before ${value} after`,
        json: JSON.stringify(value),
        url: encodeURIComponent(value),
        b64: Buffer.from(value).toString("base64"),
        b64url: Buffer.from(value).toString("base64url"),
        hex: Buffer.from(value).toString("hex"),
        internal: `key=${internalValue}`,
        keep: `placeholder=${placeholder}`,
        nested: [{ line: value }],
    });

    assert.equal(result.raw, `before ${placeholder} after`);
    assert.equal(result.json, `"${placeholder}"`);
    assert.equal(result.url, placeholder);
    assert.equal(result.b64, placeholder);
    assert.equal(result.b64url, placeholder);
    assert.equal(result.hex, placeholder);
    assert.equal(result.internal, `key=${internalPlaceholder}`);
    assert.equal(result.keep, `placeholder=${placeholder}`);
    assert.equal(result.nested[0].line, placeholder);
    assert.equal(JSON.stringify(result).includes(internalValue), false);
});

test("공개 시크릿 목록과 프롬프트에는 내부 시크릿이 들어가지 않는다", async (t) => {
    const { store, vault } = await secretModules(t);
    store.createSecret({ name: "Public", value: "public-value-1" });
    const internalId = store.createInternalSecret("internal-value-2");

    assert.equal(
        store.getSecretValues().some((s) => s.id === internalId),
        false,
    );
    assert.equal(
        store.getAllSecretValues().some((s) => s.id === internalId),
        true,
    );
    assert.match(vault.formatSecretsForPrompt(), /Public/);
    assert.equal(vault.formatSecretsForPrompt().includes(internalId), false);
});

test("파일 도구와 파일 관리자는 금고 경로를 차단하지 않는다", async () => {
    const missing = path.join(SYSTEM_SECRETS_DIR, `missing-${crypto.randomUUID()}`);

    const read = executeFileRead({ path: missing });
    assert.equal(read.error, "file not found");
    assert.equal(read.path, missing);

    const sent = await executeSendFileTool("send_file", { path: missing });
    assert.equal(sent.error, `file not found: ${missing}`);

    assert.equal(assertWritable(missing), missing);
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
