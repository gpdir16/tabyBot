[English](README.md) | 한국어

# tabyBot

개인용 오픈소스 에이전트 프로그램이며, Grok Bot의 개념과 Telegram의 사용성에서 영감을 받았습니다.

**균형:** 쓰기 쉬운것과 커스텀하기 좋은것의 중간정도입니다. Hermes처럼 복잡하지 않고, Grok Bot처럼 단순하지 않습니다.

**끈기:** 작업을 시키면 몇 시간이 걸리든 문제가 생기든 어떻게든 해결하고, 수행합니다.

**간단:** 메모리, 스킬, 자기개선, 예약 작업, 할 일 목록, 웹 브라우징, GUI 앱 사용 등의 기능이 추가 설정 없이 작동합니다.

**편안:** 시끄러운 중간 발화가 없습니다. 더이상 에이전트가 매 턴마다 별 필요도없는 내용을 출력하는것을 보지 않아도 됩니다.

설명을 건너뛰고 바로 설치하고 싶으신가요? [이곳](#빠른-시작)을 누르세요.

<img width="1599" height="1103" alt="CleanShot 2026-10-24 at 4 46 09 PM" src="https://github.com/user-attachments/assets/06a90fc5-c668-41b4-9d29-62f726cb1150" />

## 할 수 있는 것

- **일상적인 채팅:** 브라우저에서 바로 답변을 받습니다. 텍스트와 이미지, 파일 등 거의 모든 형식을 지원합니다.
- **추론 제공자 연결:** OpenAI, OpenRouter, OrcaRouter, Synthetic, Upstage, Ollama(로컬 & Cloud), ZenMux, OpenCode Go, Codex OAuth, Grok OAuth, GitHub Copilot OAuth, Claude OAuth(Pro/Max) 또는 직접 구축한 API 엔드포인트와 연동합니다.
- **Skills, MCP:** 에이전트에게 원하는 기능과 도구를 추가할 수 있습니다. 직접 설치시키지 않아도 에이전트가 필요한 것을 찾아 설치합니다.
- **예약 작업:** 정기적으로 실행해야 하는 작업을 반복해서 실행하고, 끝나면 보고하거나 필요하지 않으면 건너뜁니다.
- **할 일 목록:** 사용자와 에이전트 모두의 할 일 목록을 관리합니다. 사용자는 일반 Todo 앱처럼 사용하고, 에이전트는 자동으로 목록을 감시하고 예약하며 사용자의 할 일을 대신 처리합니다.
- **여러 에이전트:** 역할별 전문 에이전트를 만들어 협업시킬 수 있습니다.
- **컴퓨터 화면:** 같은 화면에서 컴퓨터의 파일을 보고 고치고, 브라우저를 보고 조작하고, 터미널을 사용합니다.
- **어디서든 실행:** Docker 컨테이너 또는 로컬 Node.js로 실행할 수 있습니다. 네이티브 지원은 macOS와 Linux이며, Windows는 Docker를 통해 작동 가능하지만 보장되지는 않습니다.
- **자기 개선:** tabyBot는 문제를 해결한 방법과 사용자의 지적을 학습합니다. 사용자가 평소에 늘 하던 일을 잊고 하지 않으면, 그 습관을 학습해 두었다가 알려주기도 합니다.
- **시크릿 금고:** 비밀번호와 API 키를 암호화된 금고에 보관합니다. 에이전트는 값을 보지 않은 채로 사용하고, 새로 필요하면 마스킹된 입력칸으로 요청합니다.
- **2단계 인증:** 로그인할 때 인증 앱의 6자리 코드를 함께 요구해서 비밀번호만으로는 들어올 수 없습니다.
- **생성 정책:** NSFW 수준, 묻지 않고 해도 되는 동작, 답변 검증, 프롬프트 주입 방어, 고보안 모드 등 편의성과 보안을 사용자 지정.
- **효율적인 운영:** 잠깐 쉬는 동안 이득일 때만 프롬프트 캐시를 유지하고, 유휴 세션을 압축하며, 날짜와 모델별 토큰 사용량과 캐시 적중률을 보여줍니다.

## 차이점

- tabyBot과 tabyAgent의 차이점: (1) tabyBot은 자체 웹 UI에서 작동하며 tabyAgent는 텔레그램에서 작동합니다. (2) 향상된 자기 개선, 드리밍 등 많은 기능이 아직 tabyBot에만 있으며 추후 tabyAgent에도 적용할 예정입니다. (3) tabyBot은 특정 플랫폼에 묶여 있지 않아 기능을 더 빠르게 추가할 수 있습니다.

| 기능              | tabyBot                   | Grok Bot            | OpenClaw     | Hermes       | ChatGPT (Chat) |
| ----------------- | ------------------------- | ------------------- | ------------ | ------------ | -------------- |
| 일상 채팅         | ✅ 예                     | ✅ 예               | ✅ 예        | ✅ 예        | ✅ 예          |
| 다중 에이전트     | ✅ 예                     | ✅ 예               | ✅ 예        | ✅ 예        | ❌ 아니요      |
| 검색              | ✅ 예                     | ✅ 예               | ✅ 예        | ✅ 예        | ✅ 예          |
| 여러 제공자 지원  | ✅ 예                     | ❌ 아니요           | ✅ 예        | ✅ 예        | ❌ 아니요      |
| 지능적 할 일 목록 | ✅ 사용자, 에이전트       | ❌ 아니요           | ❌ 아니요    | ❌ 아니요    | ❌ 아니요      |
| 원격 컴퓨터 제어  | ✅ 브라우저, 파일, 터미널 | ✅ 브라우저, 터미널 | ❌ 아니요    | ❌ 아니요    | ❌ 아니요      |
| 먼저 말 걸어주기  | ✅ 예                     | ❌ 아니요           | ❌ 아니요    | ❌ 아니요    | ❌ 아니요      |
| 스킬 지원         | ✅ 예                     | ✅ 예               | ✅ 예        | ✅ 예        | ❌ 아니요      |
| MCP 지원          | ✅ 예                     | ✅ 예               | ✅ 예        | ✅ 예        | ✅ 개발자 모드 |
| 예약 작업         | ✅ 예                     | ✅ 예               | ✅ 예        | ✅ 예        | ✅ 예          |
| 자기 개선         | ✅ 예                     | ✅ 예               | ✅ 예        | ✅ 예        | ❌ 아니요      |
| 터미널 사용       | ✅ 예                     | ✅ 예               | ✅ 예        | ✅ 예        | ❌ 샌드박스만  |
| 브라우저 사용     | ✅ 예                     | ✅ 예               | ✅ 예        | ✅ 예        | ❌ 아니요      |
| GUI 앱 제어       | ✅ 예                     | ✅ 예               | ✅ 예        | ✅ 예        | ❌ 아니요      |
| 로컬 실행         | ✅ 예                     | ❌ 아니요           | ✅ 예        | ✅ 예        | ❌ 아니요      |
| NSFW 레벨 설정    | ✅ 허용, 차단             | ❌ 기능 없음        | ❌ 기능 없음 | ❌ 기능 없음 | ❌ 차단        |
| 라이선스          | ✅ AGPL-3.0               | ❌ 독점             | ✅ MIT       | ✅ MIT       | ❌ 독점        |

> 테스트시 Grok OAuth 제공자와 Grok 4.6 모델을 사용했습니다.

## 사용 예시 프롬프트

- "디지털오션 저번달 청구액 얼마냐"
- "문서 폴더에 파일들 중에서 '보고서'라는 단어가 들어간 파일들 싹다 찾아서 요약해줘"
- "gemma4 e4b랑 e2b 성능 직접 이 컴에서 돌려서 테스트한다음에 비교"
- "다음주 일정들 정리좀"
- "이 엑셀파일에서 매출 행 삭제하고 값 들어간 열에는 색 강조해줘"
- "chatgpt 플러스 구독좀 대신 취소시켜줘"
- "(X/Reddit 등 링크) 이거 진짜 되는거임?"
- "(붙여넣은 긴 글) 요약"
- "나중에 너가 쓸수있게 내 이메일 계정 기억해둬 주소는 ()야"
- "전에 알려준 메일 계정으로 스포티파이 가입좀 해놔줘"
- "(논문 링크) 요거 쉽게 이해 가능하게 시각화해줘"
- "privatestater analytics랑 privatestater captcha 이거 구글 애널리틱스랑 리캡차랑 비교해줘"
- "프라이버시 존중하는 gmail 대안이 뭐가있지?"
- "좀이따 점심 뭐먹을까 통장에 4328원 있는데"
- "매일 아침 8시에 오늘 날씨랑 할 일 정리해서 보내줘"
- "(만화/채널 링크) 새거 올라오면 알려줘"
- "할 일 목록에 넣어둔 것 중에 네가 할 수 있는 건 알아서 처리해줘"
- "나 매일 밤 9시쯤 일본어 공부하는데, 까먹고 안 하면 찔러줘"
- "저번에 얘기했던 그거 뭐였더라"
- "번역 전문 봇 하나 만들어서 이 문서 통째로 번역시켜줘"
- "아까 한 거 틀렸어. 다음부터는 이렇게 해"
- "몇 시간 걸려도 되니까 이 폴더 사진들 전부 날짜별로 정리해줘"
- "퇴근 전에 오늘 한 일 요약해서 알려줘"

## 빠른 시작

### 설치 옵션 A: 자동 스크립트 사용

#### 1. 설치 (Linux / macOS)

터미널에 아래 한 줄을 붙여넣고 엔터를 누르세요. 설치에 시간이 오래 걸릴 수 있으니 기다려 주세요.

Docker 또는 로컬 실행 방식을 선택할 수 있으며, 보안 및 격리를 위해 Docker를 권장합니다.

**요구사항.** Docker 실행을 선택하면 필요한 것을 모두 자동으로 설치합니다. 로컬 실행을 선택하면 Node.js 22 이상이 설치되어 있어야 합니다.

자동 스크립트는 Windows를 지원하지 않습니다. Windows를 사용 중이라면 메인 OS를 Linux 기반 배포판으로 전환하는 것을 고려해 보세요. 대부분의 경우 더 빠르고 프라이버시 친화적이며 자유가 보장됩니다.

```bash
curl -fsSL https://raw.githubusercontent.com/gpdir16/tabyBot/main/scripts/install.sh | bash
```

나중에 tabyBot를 업데이트하려면 위 명령을 다시 실행하세요. 설정과 메모리는 그대로 유지됩니다.

기본적으로 웹 UI는 모든 네트워크 인터페이스에서 수신하므로 같은 네트워크의 다른 기기에서도 `http://<LAN-IP>:8999`로 접속할 수 있습니다. 이 기기에서만 쓰려면 `TABYBOT_BIND=127.0.0.1`로 다시 설치하세요. 네트워크에 열어둘 때는 첫 접속 화면에서 계정을 만들어 로그인을 요구하는 것을 권장합니다. 계정을 만들기 전까지는 UI와 API가 열려 있습니다.

#### 2. 웹 UI에서 설정

1. 브라우저에서 `http://localhost:8999`를 여세요. 첫 접속에 사용자 이름과 비밀번호로 계정을 만들라고 안내하며, 건너뛸 수 있습니다.
2. 설정 마법사가 언어, LLM 제공자, API 키, 모델을 안내합니다.
3. 설정이 끝나면 바로 대화를 시작할 수 있습니다.

언제든 설정에서 언어, 모델, 사고 수준 등을 변경할 수 있습니다.

### 설치 옵션 B: Docker Compose (권장하지 않음)

```bash
git clone https://github.com/gpdir16/tabyBot.git
cd tabyBot
cp .env.example .env
docker compose up -d
```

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
