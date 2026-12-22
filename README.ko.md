[English](README.md) | 한국어

# tabyBot

tabyBot은 내 컴퓨터에서 직접 돌리는 AI 에이전트입니다. 질문에 답하고, 메모리와 스킬, 할 일, 예약을 스스로 관리하며, 컴퓨터의 브라우저와 파일, 터미널, 데스크톱 앱을 사용합니다.

**적당함:** 쓰기 쉬운것과 커스텀하기 좋은것의 중간정도입니다. Hermes처럼 복잡하지 않고, Grok Bot처럼 단순하지 않습니다.

**지속함:** 작업을 시키면 몇 시간이 걸리든 문제가 생기든 어떻게든 해결하고, 수행합니다.

**똑똑함:** 나보다 더 잘 기억해주고, 먼저 알려주고, 먼저 해줍니다. 어제 물어보고 잊었던게 있나요? 괜찮습니다. tabyBot이 당신이 그걸 잊었다는걸 알고 다시 알려줄겁니다.

**유용함:** 메모리, 스킬, 자기개선, 예약 작업, 할 일 목록, 웹 브라우징, GUI 앱 사용 등의 기능이 설정 없이 작동합니다.

**편안함:** 시끄러운 중간 발화가 없습니다. 더이상 에이전트가 매 턴마다 별 필요도없는 내용을 지저분하게 출력하는것을 보지 않아도 됩니다.

**안전함:** 직접 셀프호스트하기때문에, 나를 막을 규정도, 나를 정지시킬 기업도, 내 정보를 판매할 브로커도 없습니다.

[**설치**](#빠른-시작) | [기능](#할-수-있는-것) | [스크린샷](#스크린샷) | [사용 예시](#사용-예시) | [라이선스](#라이선스)

[![최신 릴리스](https://img.shields.io/github/v/release/gpdir16/tabyBot?style=flat-square)](https://github.com/gpdir16/tabyBot/releases)
[![라이선스: AGPL-3.0](https://img.shields.io/badge/license-AGPL--3.0-blue?style=flat-square)](LICENSE)
[![Node](https://img.shields.io/badge/node-%3E%3D22-green?style=flat-square)](https://nodejs.org)
[![Docker 이미지](https://img.shields.io/badge/image-ghcr.io%2Fgpdir16%2Ftabybot-blue?style=flat-square)](https://github.com/gpdir16/tabyBot/pkgs/container/tabybot)

![tabyBot 메인 채팅 화면](assets/screenshots/main.png)

## 빠른 시작

### 요구사항

- macOS, Linux, Windows 10/11
- Docker (Windows에서는 필수, macOS와 Linux에서는 선택)
- Node.js 22 이상 (로컬 설치에 필요)
- 키보드, 마우스

### 설치 (Linux / macOS)

```bash
curl -fsSL https://raw.githubusercontent.com/gpdir16/tabyBot/main/scripts/install.sh | bash
```

설치에 시간이 걸리므로 끝날 때까지 몇분정도 기다리세요.

### 설치 (Windows)

먼저 Docker Desktop을 설치하고 Linux 컨테이너 모드로 실행합니다. 그런 다음 아래 명령을 입력합니다.

```powershell
irm https://raw.githubusercontent.com/gpdir16/tabyBot/main/scripts/install.ps1 | iex
```

<details>
<summary>[클릭해서 펼치기] Docker Compose를 통한 설치 방법</summary>

컨테이너를 직접 관리할 때 씁니다. 설치 스크립트가 더 간단합니다.

```bash
git clone https://github.com/gpdir16/tabyBot.git
cd tabyBot
cp .env.example .env
docker compose up -d
```

</details>

<details>
<summary>[클릭해서 펼치기] Docker와 로컬 설치중 무엇을 선택해야하나요?</summary>

> Docker를 선택하세요. 실사용중인 컴퓨터에 설치하는 경우 Docker를 선택하세요. 에이전트 전용 컴퓨터(홈서버)에 설치하는 경우 Docker를 선택하세요. 아니 그냥 무슨 경우든 Docker를 선택하세요.

<details>
<summary>[클릭해서 펼치기] 왜죠? 전 로컬이 좋은데요</summary>

> 컴퓨터 뷰, 브라우저 등 주요 기능이 Docker 설치에서만 제대로 동작합니다.

<details>
<summary>[클릭해서 펼치기] 대체 왜 그렇게 설계한거죠?</summary>

> Docker에서는 그냥 어떤걸 설치시킬지 적어두면 끝이지만, 로컬에서 그것들을 지원하려면 모든 운영체제, 모든 환경을 고려해야합니다. 전 그러기 싫어요. 그냥 도커쓰세요.

</details>

</details>

</details>

### 웹 UI에서 설정

1. `http://localhost:8999`를 엽니다. 첫 화면에서 사용자 이름과 비밀번호를 설정할수 있습니다.
2. 설정 마법사에서 언어와 제공자, API 키, 모델을 설정합니다.
3. 바로 대화할 준비가 되었습니다.

<details>
<summary>[클릭해서 펼치기] 어떤 제공자와 모델을 사용해야하나요?</summary>

> 이미 구독중인 AI 제공자(ChatGPT, Claude 등)이 있다면 그것을 사용하세요. 구독중인게 없다면 OpenCode Go ($10/mo) 제공자를 통해 Deepseek V4.1 Flash를 사용하는것을 가장 추천합니다. (최고의 가성비)

</details>

### 업데이트와 백업

업데이트하려면 설치 스크립트를 다시 실행하세요. 코드(앱)만 교체하고 데이터는 그대로 둡니다.

Docker에서 실행되는 tabyBot을 백업하려면 `tabybot-user` 볼륨을, 로컬에서 실행되는 tabyBot을 백업하려면 `~/.tabybot/user`를 복사해 안전한곳에 저장하세요. 설정과 세션, 메모리, 스킬, 할 일, 암호화된 시크릿 저장소 등 모든것이 여기에 있습니다. 유출되지 않도록 각별히 조심히 관리하세요.

설치 스크립트는 설정을 `~/.tabybot/.env`에 저장합니다. 윈도우에서는 설정 파일이 `%USERPROFILE%\.tabybot\.env`입니다. 포트나 접속 주소를 바꾸려면 이 파일에서 `TABYBOT_PORT`나 `TABYBOT_BIND`를 고친 뒤 설치 스크립트를 다시 실행해 적용합니다.

## 할 수 있는 것

### 채팅과 에이전트

- **채팅:** 당연하지만 채팅에 답합니다. 그리고 작업을 실제로 수행하기도 하죠.
- **제공자:** OpenAI, OpenRouter, OpenCode Go, Codex OAuth, Claude OAuth 등을 연결할수 있습니다.
- **여러 에이전트:** 에이전트는 한명의 비서와 비슷합니다. 그리고 에이전트들과 그룹 채팅을 만들수도 있습니다.
- **스킬과 MCP:** 에이전트에게 기능과 도구를 더하고, 필요한 것을 스스로 찾아 설치하게 합니다.
- **생성 정책:** NSFW 수준, 묻지 않고 해도 되는 동작, 답변 검증, 프롬프트 주입 방어, 높은 보안 모드 등 편의성과 보안을 사용자 지정할수 있습니다.
- **시크릿 금고:** 비밀번호와 API 키등을 금고에 두고, 에이전트가 값을 보지 않은 채 사용할수 있도록 보호합니다.

### 작업과 자동화

- **할 일:** 사용자와 에이전트가 함께 투두리스트를 사용합니다.
- **긴 작업:** 도구 호출을 거치며 완료될때까지 계속 진행합니다.
- **검증:** 에이전트가 답한것을 한 번 더 검증합니다.
- **자기 개선:** 문제를 해결한 방법과 사용자의 지적을 학습하고, 놓친 습관을 다시 알려줍니다.

### 컴퓨터 유즈

- **브라우저:** 에이전트가 직접 브라우저를 사용합니다.
- **파일과 터미널:** 파일을 찾고, 보고, 고치고, 올리고, 내려받으며, 컴퓨터에서 명령을 실행합니다.

### 비용 최적화

- **캐시 유지 지원:** 제공자 캐시가 만료되어 비용이 늘어나지 않도록 캐시 유지 핑을 자동으로 보냅니다. 사용자가 설정할것은 없으며, 자동으로 tabyBot을 사용할때마다 사용 습관이 학습되어 최적의 설정으로 자동 적용됩니다.

## 스크린샷

| 채팅                                                    | 할 일                                                                     |
| ------------------------------------------------------- | ------------------------------------------------------------------------- |
| ![기억과 첨부가 있는 채팅](assets/screenshots/chat.png) | ![사용자와 에이전트가 함께 쓰는 할 일 목록](assets/screenshots/todos.png) |

| 제공자                                           | 시크릿                                                  |
| ------------------------------------------------ | ------------------------------------------------------- |
| ![제공자 목록](assets/screenshots/providers.png) | ![암호화된 시크릿 금고](assets/screenshots/secrets.png) |

| 생성 정책                                                   | 컴퓨터                                                      |
| ----------------------------------------------------------- | ----------------------------------------------------------- |
| ![생성 정책 설정](assets/screenshots/generation-policy.png) | ![브라우저와 파일, 터미널](assets/screenshots/computer.png) |

## 사용 예시

- "디지털오션 저번달 청구액 얼마야"
- "문서 폴더에 파일들 중에서 '보고서'라는 단어가 들어간 파일들 싹다 찾아서 요약해줘"
- "이 엑셀파일에서 매출 행 삭제하고 값 들어간 열에는 색 강조해줘"
- "chatgpt 플러스 구독좀 취소시켜줘"
- "privatestater analytics 이거 구글 애널리틱스랑 비교해줘"
- "매일 8시에 오늘 날씨랑 할 일 정리해서 보내줘"
- "(채널 링크) 새거 올라오면 알려줘"

## 제3자 라이선스

| 프로젝트                       | 버전    | 라이선스             | 출처                                                                |
| ------------------------------ | ------- | -------------------- | ------------------------------------------------------------------- |
| tabyAgent                      | 없음    | AGPL-3.0             | [저장소](https://github.com/gpdir16/tabyAgent)                      |
| marked                         | 12.0.2  | MIT                  | [저장소](https://github.com/markedjs/marked)                        |
| DOMPurify                      | 3.1.6   | Apache-2.0 / MPL-2.0 | [저장소](https://github.com/cure53/DOMPurify)                       |
| Highlight.js                   | 11.9.0  | BSD-3-Clause         | [저장소](https://github.com/highlightjs/highlight.js)               |
| xterm.js                       | 없음    | MIT                  | [저장소](https://github.com/xtermjs/xterm.js)                       |
| @modelcontextprotocol/sdk      | 1.30.0  | MIT                  | [저장소](https://github.com/modelcontextprotocol/typescript-sdk)    |
| node-cron                      | 3.0.3   | ISC                  | [저장소](https://github.com/node-cron/node-cron)                    |
| openai                         | 4.104.0 | Apache-2.0           | [저장소](https://github.com/openai/openai-node)                     |
| web-push                       | 3.6.7   | MPL-2.0              | [저장소](https://github.com/web-push-libs/web-push)                 |
| prettier                       | 3.8.3   | MIT                  | [저장소](https://github.com/prettier/prettier)                      |
| @biomejs/biome                 | 2.5.15  | MIT / Apache-2.0     | [저장소](https://github.com/biomejs/biome)                          |
| @anthropic-ai/claude-agent-sdk | 0.3.296 | Proprietary          | [저장소](https://github.com/anthropics/claude-agent-sdk-typescript) |
| zod                            | 4.6.7   | MIT                  | [저장소](https://github.com/colinhacks/zod)                         |
| camofox-browser                | 2.4.7   | MIT                  | [저장소](https://github.com/redf0x1/camofox-browser)                |
| Camoufox                       | 없음    | MPL-2.0              | [저장소](https://github.com/daijro/camoufox)                        |
| uBlock Origin                  | 1.77.0  | GPL-3.0              | [저장소](https://github.com/gorhill/uBlock)                         |
| Playwright                     | 없음    | Apache-2.0           | [저장소](https://github.com/microsoft/playwright)                   |

<details>
<summary>전이 의존성</summary>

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

## 라이선스

AGPL-3.0
