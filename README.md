English | [한국어](README.ko.md)

# tabyBot

tabyBot is an AI agent that runs on your computer. It answers questions, manages its own memory, skills, todos, and schedules, and uses the browser, files, terminal, and desktop apps on the machine.

**Balanced:** a middle ground between easy to use and easy to customize. Not as complex as Hermes, not as simple as Grok Bot.

**Persistent:** give it a task, and it finds a way to get it done, however many hours it takes or whatever goes wrong.

**Smart:** it remembers better than you do, speaks up first, and acts first. Asked something yesterday and forgot? No problem. tabyBot knows you forgot and tells you again.

**Useful:** memory, skills, self-improvement, scheduled tasks, todo lists, web browsing, and GUI app control work without setup.

**Comfortable:** no noisy interjections. You no longer have to watch the agent clutter every turn with things you do not need.

**Safe:** you self-host it, so there are no rules to block you, no company to suspend you, and no broker to sell your data.

[**Install**](#quick-start) | [Features](#what-it-can-do) | [Screenshots](#screenshots) | [Examples](#example-prompts) | [License](#license)

[![Latest release](https://img.shields.io/github/v/release/gpdir16/tabyBot?style=flat-square)](https://github.com/gpdir16/tabyBot/releases)
[![License: AGPL-3.0](https://img.shields.io/badge/license-AGPL--3.0-blue?style=flat-square)](LICENSE)
[![Node](https://img.shields.io/badge/node-%3E%3D22-green?style=flat-square)](https://nodejs.org)
[![Docker image](https://img.shields.io/badge/image-ghcr.io%2Fgpdir16%2Ftabybot-blue?style=flat-square)](https://github.com/gpdir16/tabyBot/pkgs/container/tabybot)

![tabyBot main chat screen](assets/screenshots/main.png)

## Quick start

### Requirements

- macOS, Linux, or Windows 10/11
- Docker (required on Windows, optional on macOS and Linux)
- Node.js 22 or later (local installs)
- A keyboard and a mouse

### Install (Linux / macOS)

```bash
curl -fsSL https://raw.githubusercontent.com/gpdir16/tabyBot/main/scripts/install.sh | bash
```

Installation takes a while. Wait a few minutes for it to finish.

### Install (Windows)

Install Docker Desktop and start it with Linux containers, then run:

```powershell
irm https://raw.githubusercontent.com/gpdir16/tabyBot/main/scripts/install.ps1 | iex
```

<details>
<summary>[Click to expand] Install with Docker Compose</summary>

Use this when you manage the container yourself. The install script is easier.

```bash
git clone https://github.com/gpdir16/tabyBot.git
cd tabyBot
cp .env.example .env
docker compose up -d
```

</details>

<details>
<summary>[Click to expand] Should I choose Docker or local?</summary>

> Choose Docker. If you are installing on the computer you use every day, choose Docker. If you are installing on a dedicated agent machine (home server), choose Docker. Actually, choose Docker in every case.

<details>
<summary>[Click to expand] Why? I like local.</summary>

> Computer view, the browser, and other main features work properly only in the Docker install.

<details>
<summary>[Click to expand] Why did you design it that way?</summary>

> In Docker, supporting those things is a matter of listing what to install and calling it done. Supporting them locally means handling every OS and every environment. I do not want to do that. Just use Docker.

</details>

</details>

</details>

### Set up in the web UI

1. Open `http://localhost:8999`. On the first screen, set a username and password.
2. The setup wizard asks for your language, provider, API key, and model.
3. You are ready to chat.

<details>
<summary>[Click to expand] Which provider and model should I use?</summary>

> If you already pay for an AI provider (ChatGPT, Claude, and so on), use that. If you do not, use OpenCode Go ($10/mo) with DeepSeek V4.1 Flash. It is the best value.

</details>

### Update and backup

To update, run the install script again. It replaces the code (the app) and leaves the data alone.

To back up a Docker install, copy the `tabybot-user` volume. To back up a local install, copy `~/.tabybot/user`. Config, sessions, memory, skills, todos, and the encrypted secret store all live there. Keep the copy safe and do not leak it.

The install script saves settings to `~/.tabybot/.env`. On Windows the settings file is `%USERPROFILE%\.tabybot\.env`. To change the port or bind address, edit `TABYBOT_PORT` or `TABYBOT_BIND` in that file and run the install script again to apply the change.

## What it can do

### Chat and agents

- **Chat:** of course it answers in chat. It also does the work.
- **Providers:** connect OpenAI, OpenRouter, OpenCode Go, Codex OAuth, Claude OAuth, and others.
- **Multiple agents:** an agent is like an assistant. You can also put several agents in a group chat.
- **Skills and MCP:** add capabilities and tools to the agent, and let it find and install what it needs.
- **Generation policy:** customize convenience and security: the NSFW level, which actions run without asking, answer verification, prompt injection defense, and high security mode.
- **Secret vault:** passwords and API keys stay in a vault, and agents use them without seeing the values.

### Work and automation

- **Todos:** you and the agents share one todo list.
- **Long tasks:** it keeps going through tool calls until the task is done.
- **Verification:** it checks the agent's answer one more time.
- **Self-improvement:** it learns from how it solved past problems and from your corrections, and reminds you about habits you dropped.

### Computer use

- **Browser:** the agent uses the browser itself.
- **Files and terminal:** find, view, edit, upload, and download files, and run commands on the machine.

### Cost optimization

- **Cache keepalive:** it sends keepalive pings so the provider cache does not expire and raise costs. There is nothing to set up; tabyBot learns your usage as you go and applies the best setting automatically.

## Screenshots

| Chat                                                             | Todos                                                                        |
| ---------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| ![Chat with memory and attachments](assets/screenshots/chat.png) | ![Todo list shared by the user and the agents](assets/screenshots/todos.png) |

| Providers                                          | Secrets                                                   |
| -------------------------------------------------- | --------------------------------------------------------- |
| ![Provider list](assets/screenshots/providers.png) | ![Encrypted secret vault](assets/screenshots/secrets.png) |

| Generation policy                                                       | Computer                                                         |
| ----------------------------------------------------------------------- | ---------------------------------------------------------------- |
| ![Generation policy settings](assets/screenshots/generation-policy.png) | ![Browser, files, and terminal](assets/screenshots/computer.png) |

## Example prompts

- "What's last month's DigitalOcean bill?"
- "Find every file in Documents that has the word report in it, then summarize them all."
- "Delete the sales row in this Excel file and highlight the columns with values."
- "Cancel my ChatGPT Plus subscription for me."
- "Compare privatestater analytics with Google Analytics."
- "Every day at 8, send me today's weather and my todos."
- "Let me know when a new one drops. (channel link)"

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
