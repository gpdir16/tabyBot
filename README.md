English | [한국어](README.ko.md)

# tabyBot

A personal open-source agent program inspired by the concept of Grok Bot and the usability of Telegram.

**Balanced:** Strikes a middle ground between ease of use and customizability. It’s not as complex as Hermes or as simple as Grok Bot.

**Persistent:** Give it a task, and it’ll find a way to get it done, no matter how many hours it takes or what problems come up.

**Simple:** Features like memory, skills, self-improvement, scheduled tasks, to-do lists, web browsing, and GUI app usage work right out of the box.

**Comfortable:** No noisy interjections. You no longer have to watch your agent spit out unnecessary stuff every turn.

Want to skip the explanation and jump straight to installation? Click [here](#quick-start).

<img width="1599" height="1103" alt="CleanShot 2026-10-24 at 4 46 09 PM" src="https://github.com/user-attachments/assets/06a90fc5-c668-41b4-9d29-62f726cb1150" />

## What it can do

- **Everyday chat:** Get answers in the browser. It accepts text, images, files, and almost any other format.
- **Spaces:** Chats, Todos, Computer, and Settings each keep their own window and address, so back, refresh, and links stay inside the space.
- **Inference providers:** Connect OpenAI, OpenRouter, OrcaRouter, Synthetic, Upstage, Ollama (local and Cloud), ZenMux, OpenCode Go, Codex OAuth, Grok OAuth, GitHub Copilot OAuth, Claude OAuth (Pro/Max), or your own API endpoint.
- **Skills, MCP:** Add the capabilities and tools you want to the agent. Even if you don't install anything yourself, the agent finds and installs what it needs.
- **Scheduled tasks:** Recurring jobs run on a schedule, report when they finish, and skip when they are not needed.
- **Todos:** Manages todo lists for both you and the agents. You use it like a regular todo app. Agents watch the list, schedule work, and handle your tasks for you.
- **Multiple agents:** Create specialist agents for different roles and have them work together.
- **Computer screen:** Browse and edit files on the machine, watch and drive the browser, and use a terminal from the same page.
- **Run it anywhere:** Run it in a Docker container or on local Node.js. It supports macOS and Linux natively. Windows can work through Docker, but that is not guaranteed.
- **Self-improvement:** tabyBot learns from how it solved past problems and from your corrections. It also learns what you do regularly and reminds you when you forget.
- **Secret vault:** Keep passwords and API keys in an encrypted vault. Agents use them without ever seeing the values, and ask you through a masked field when they need a new one.
- **Two-step verification:** Sign-in can require a 6-digit code from an authenticator app, so a password alone is not enough.
- **Generation policy:** Customize convenience and security, including the NSFW level, which actions run without asking, answer verification, prompt injection defense, and high security mode.
- **Storage:** Shows where disk space goes: conversation history, uploads, browser data, temporary files, and other files.
- **Cost efficiency:** Keeps the prompt cache warm during short breaks only when that saves money, compacts sessions that sit idle, and shows token usage and cache hit rate by day and model.

## Differences

- Differences between tabyBot and tabyAgent: (1) tabyBot runs in its own web UI while tabyAgent runs on Telegram. (2) Many features, like improved self-improvement and dreaming, are only in tabyBot for now and will be ported to tabyAgent later. (3) tabyBot is not tied to a specific platform, so it gets new features faster.

| Feature                 | tabyBot                     | Grok Bot             | OpenClaw         | Hermes           | ChatGPT (Chat)  |
| ----------------------- | --------------------------- | -------------------- | ---------------- | ---------------- | --------------- |
| Everyday chat           | ✅ Yes                      | ✅ Yes               | ✅ Yes           | ✅ Yes           | ✅ Yes          |
| Multiple agents         | ✅ Yes                      | ✅ Yes               | ✅ Yes           | ✅ Yes           | ❌ No           |
| Search                  | ✅ Yes                      | ✅ Yes               | ✅ Yes           | ✅ Yes           | ✅ Yes          |
| Multiple providers      | ✅ Yes                      | ❌ No                | ✅ Yes           | ✅ Yes           | ❌ No           |
| Smart todo list         | ✅ User + agents            | ❌ No                | ❌ No            | ❌ No            | ❌ No           |
| Remote computer control | ✅ Browser, files, terminal | ✅ Browser, terminal | ❌ No            | ❌ No            | ❌ No           |
| Proactive outreach      | ✅ Yes                      | ❌ No                | ❌ No            | ❌ No            | ❌ No           |
| Skills                  | ✅ Yes                      | ✅ Yes               | ✅ Yes           | ✅ Yes           | ❌ No           |
| MCP                     | ✅ Yes                      | ✅ Yes               | ✅ Yes           | ✅ Yes           | ✅ Dev mode     |
| Scheduled tasks         | ✅ Yes                      | ✅ Yes               | ✅ Yes           | ✅ Yes           | ✅ Yes          |
| Self-improvement        | ✅ Yes                      | ✅ Yes               | ✅ Yes           | ✅ Yes           | ❌ No           |
| Terminal                | ✅ Yes                      | ✅ Yes               | ✅ Yes           | ✅ Yes           | ❌ Sandbox only |
| Browser                 | ✅ Yes                      | ✅ Yes               | ✅ Yes           | ✅ Yes           | ❌ No           |
| GUI apps                | ✅ Yes                      | ✅ Yes               | ✅ Yes           | ✅ Yes           | ❌ No           |
| Local execution         | ✅ Yes                      | ❌ No                | ✅ Yes           | ✅ Yes           | ❌ No           |
| NSFW level              | ✅ Allow, block             | ❌ Not available     | ❌ Not available | ❌ Not available | ❌ Block        |
| License                 | ✅ AGPL-3.0                 | ❌ Proprietary       | ✅ MIT           | ✅ MIT           | ❌ Proprietary  |

> Tests used the Grok OAuth provider and the Grok 4.6 model.

## Example prompts

- "What's last month's DigitalOcean bill?"
- "Find every file in Documents that contains the word report and summarize them all."
- "Run gemma4 e4b and e2b on this machine yourself, then compare them."
- "Organize next week's schedule."
- "Delete the sales row in this Excel file and highlight the columns that have values."
- "Cancel my ChatGPT Plus subscription for me."
- "Is this actually real? (X/Reddit link)"
- "Summarize this (long pasted text)."
- "Remember my email account so you can use it later. The address is ()."
- "Sign up for Spotify with the email account I told you about earlier."
- "Visualize this paper so it's easy to understand. (paper link)"
- "Compare privatestater analytics and privatestater captcha with Google Analytics and reCAPTCHA."
- "What's a privacy-respecting Gmail alternative?"
- "What should I eat for lunch in a bit? I have 4,328 won in my account."
- "Every morning at 8, send me today's weather and my todos."
- "Let me know when a new one drops. (manga/channel link)"
- "If there's anything on my todo list you can handle, just do it."
- "I study Japanese around 9pm every night. Nudge me if I forget."
- "What was that thing we talked about before?"
- "Make a translation specialist bot and have it translate this whole document."
- "That thing you did earlier was wrong. Do it this way from now on."
- "Take as long as you need. Organize every photo in this folder by date."
- "Before I get off work, summarize what I did today."

## Quick start

### Option A: Installer script

#### 1. Install (Linux / macOS)

Paste the line below into a terminal and press Enter. Installation can take a while, so wait for it to finish.

You can choose Docker or a local run. Docker is recommended for security and isolation.

**Requirements.** With Docker, the installer sets up everything you need. For a local run, install Node.js 22 or later first.

The installer does not support Windows. If you are on Windows, consider switching your main OS to a Linux-based distribution. In most cases it is faster and more private, and it leaves you more freedom.

```bash
curl -fsSL https://raw.githubusercontent.com/gpdir16/tabyBot/main/scripts/install.sh | bash
```

To update tabyBot later, run the same command again. Settings and memory are kept.

By default the web UI listens on all interfaces, so other devices on your network can reach it at `http://<your-LAN-IP>:8999`. To restrict it to this machine only, reinstall with `TABYBOT_BIND=127.0.0.1`. When it is open to the network, create an account on the first-visit screen so the UI requires sign-in. Until an account exists, the UI and API are open.

#### 2. Set up in the web UI

1. Open `http://localhost:8999` in a browser. It asks you to create an account with a username and password. You can skip this step.
2. The setup wizard walks you through language, LLM provider, API key, and model.
3. When setup is done, you can start chatting.

You can change language, model, thinking level, and more in settings at any time.

### Option B: Docker Compose (not recommended)

```bash
git clone https://github.com/gpdir16/tabyBot.git
cd tabyBot
cp .env.example .env
docker compose up -d
```

## Third-party licenses

| Project                        | Version | License              | Source                                                                  |
| ------------------------------ | ------- | -------------------- | ----------------------------------------------------------------------- |
| tabyAgent                      | n/a     | AGPL-3.0             | [Repository](https://github.com/gpdir16/tabyAgent)                      |
| marked                         | 12.0.2  | MIT                  | [Repository](https://github.com/markedjs/marked)                        |
| DOMPurify                      | 3.1.6   | Apache-2.0 / MPL-2.0 | [Repository](https://github.com/cure53/DOMPurify)                       |
| Highlight.js                   | 11.9.0  | BSD-3-Clause         | [Repository](https://github.com/highlightjs/highlight.js)               |
| xterm.js                       | n/a     | MIT                  | [Repository](https://github.com/xtermjs/xterm.js)                       |
| @modelcontextprotocol/sdk      | 1.30.0  | MIT                  | [Repository](https://github.com/modelcontextprotocol/typescript-sdk)    |
| node-cron                      | 3.0.3   | ISC                  | [Repository](https://github.com/node-cron/node-cron)                    |
| openai                         | 4.104.0 | Apache-2.0           | [Repository](https://github.com/openai/openai-node)                     |
| web-push                       | 3.6.7   | MPL-2.0              | [Repository](https://github.com/web-push-libs/web-push)                 |
| prettier                       | 3.8.3   | MIT                  | [Repository](https://github.com/prettier/prettier)                      |
| @biomejs/biome                 | 2.5.15  | MIT / Apache-2.0     | [Repository](https://github.com/biomejs/biome)                          |
| @anthropic-ai/claude-agent-sdk | 0.3.296 | Proprietary          | [Repository](https://github.com/anthropics/claude-agent-sdk-typescript) |
| zod                            | 4.6.7   | MIT                  | [Repository](https://github.com/colinhacks/zod)                         |
| camofox-browser                | 2.4.7   | MIT                  | [Repository](https://github.com/redf0x1/camofox-browser)                |
| Camoufox                       | n/a     | MPL-2.0              | [Repository](https://github.com/daijro/camoufox)                        |
| uBlock Origin                  | 1.77.0  | GPL-3.0              | [Repository](https://github.com/gorhill/uBlock)                         |
| Playwright                     | n/a     | Apache-2.0           | [Repository](https://github.com/microsoft/playwright)                   |

<details>
<summary>Transitive npm dependencies</summary>

- **Apache-2.0:** `ecdsa-sig-formatter`, `openai`
- **BSD-2-Clause:** `json-schema-typed`, `webidl-conversions`
- **BSD-3-Clause:** `buffer-equal-constant-time`, `fast-uri`, `qs`
- **ISC:** `inherits`, `isexe`, `minimalistic-assert`, `node-cron`, `once`, `setprototypeof`, `which`, `wrappy`, `zod-to-json-schema`
- **MIT:** `@anthropic-ai/sdk`, `@babel/runtime`, `@hono/node-server`, `@modelcontextprotocol/sdk`, `@stablelib/base64`, `@types/node`, `@types/node-fetch`, `abort-controller`, `accepts`, `agent-base`, `agentkeepalive`, `ajv`, `ajv-formats`, `asn1.js`, `asynckit`, `bn.js`, `body-parser`, `bytes`, `call-bind-apply-helpers`, `call-bound`, `combined-stream`, `content-disposition`, `content-type`, `cookie`, `cookie-signature`, `cors`, `cross-spawn`, `debug`, `delayed-stream`, `depd`, `dunder-proto`, `ee-first`, `encodeurl`, `es-define-property`, `es-errors`, `es-object-atoms`, `es-set-tostringtag`, `escape-html`, `etag`, `event-target-shim`, `eventsource`, `eventsource-parser`, `express`, `express-rate-limit`, `fast-deep-equal`, `finalhandler`, `form-data`, `form-data-encoder`, `formdata-node`, `forwarded`, `fresh`, `function-bind`, `get-intrinsic`, `get-proto`, `gopd`, `has-symbols`, `has-tostringtag`, `hasown`, `hono`, `http-errors`, `http_ece`, `https-proxy-agent`, `humanize-ms`, `iconv-lite`, `ip-address`, `ipaddr.js`, `is-promise`, `jose`, `json-schema-to-ts`, `json-schema-traverse`, `jwa`, `jws`, `math-intrinsics`, `media-typer`, `merge-descriptors`, `mime-db`, `mime-types`, `minimist`, `ms`, `negotiator`, `node-domexception`, `node-fetch`, `object-assign`, `object-inspect`, `on-finished`, `parseurl`, `path-key`, `path-to-regexp`, `pkce-challenge`, `prettier`, `proxy-addr`, `range-parser`, `raw-body`, `require-from-string`, `router`, `safe-buffer`, `safer-buffer`, `send`, `serve-static`, `shebang-command`, `shebang-regex`, `side-channel`, `side-channel-list`, `side-channel-map`, `side-channel-weakmap`, `standardwebhooks`, `statuses`, `toidentifier`, `tr46`, `ts-algebra`, `type-is`, `undici-types`, `unpipe`, `uuid`, `vary`, `web-streams-polyfill`, `whatwg-url`, `zod`
- **MIT / Apache-2.0:** `@biomejs/cli-darwin-arm64`, `@biomejs/cli-darwin-x64`, `@biomejs/cli-linux-arm64`, `@biomejs/cli-linux-arm64-musl`, `@biomejs/cli-linux-x64`, `@biomejs/cli-linux-x64-musl`, `@biomejs/cli-win32-arm64`, `@biomejs/cli-win32-x64`
- **MPL-2.0:** `web-push`
- **Unlicense:** `fast-sha256`
- **Proprietary (Anthropic):** `@anthropic-ai/claude-agent-sdk-darwin-arm64`, `@anthropic-ai/claude-agent-sdk-darwin-x64`, `@anthropic-ai/claude-agent-sdk-linux-arm64`, `@anthropic-ai/claude-agent-sdk-linux-arm64-musl`, `@anthropic-ai/claude-agent-sdk-linux-x64`, `@anthropic-ai/claude-agent-sdk-linux-x64-musl`, `@anthropic-ai/claude-agent-sdk-win32-arm64`, `@anthropic-ai/claude-agent-sdk-win32-x64`

</details>

## License

AGPL-3.0
