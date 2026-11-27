FROM node:22-bookworm-slim

ARG TABYBOT_VERSION=dev
ARG CAMOFOX_VERSION=2.4.7
# camoufox-js는 지원 범위의 최신 릴리스를 받는다. juggler 패치가 깨지지 않도록 브라우저 릴리스를 고정한다.
ARG CAMOFOX_BROWSER_RELEASE=beta.42

WORKDIR /app
ENV TABYBOT_VERSION=${TABYBOT_VERSION}
ENV TABYBOT_MODE=docker
RUN printf '%s\n' "${TABYBOT_VERSION}" > /app/VERSION
LABEL org.opencontainers.image.version="${TABYBOT_VERSION}"
LABEL org.opencontainers.image.source="https://github.com/gpdir16/tabyBot"
LABEL org.opencontainers.image.licenses="AGPL-3.0"
LABEL org.opencontainers.image.title="tabyBot"
ENV USER_DIR=/app/user
ENV HOME=/app/user
ENV APP_ROOT=/app
EXPOSE 8999
ENV CODES_DIR=/app/codes
ENV CONFIG_DIR=/app/codes/config
ENV NODE_ENV=production
ENV HEADLESS=true
ENV CAMOFOX_VERSION=${CAMOFOX_VERSION}
ENV CAMOFOX_BROWSER_RELEASE=${CAMOFOX_BROWSER_RELEASE}
ENV CAMOFOX_HOST=127.0.0.1
ENV CAMOFOX_PORT=9377
ENV CAMOFOX_AUTH_MODE=disabled
ENV CAMOFOX_HUMANIZE=true
ENV CAMOFOX_PROFILES_DIR=/app/user/camofox/profiles
ENV CAMOFOX_COOKIES_DIR=/app/user/camofox/cookies
ENV CAMOFOX_DOWNLOADS_DIR=/app/user/camofox/downloads
ENV CAMOFOX_TRACES_DIR=/app/user/camofox/traces

# 스크린 스트림은 ImageMagick import → JPEG → WebSocket이라 x11vnc/websockify는 안 쓴다.
# git/make/g++ 같은 범용 도구는 봇이 필요할 때 root로 apt-get install 할 수 있게 뺀다.
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        xvfb \
        libgtk-3-0 \
        libdbus-glib-1-2 \
        libxt6 \
        libx11-xcb1 \
        libasound2 \
        libdrm2 \
        libgbm1 \
        libxcomposite1 \
        libxcursor1 \
        libxdamage1 \
        libxfixes3 \
        libxi6 \
        libxrandr2 \
        libxrender1 \
        libxss1 \
        libxtst6 \
        libnss3 \
        libnspr4 \
        libatk1.0-0 \
        libatk-bridge2.0-0 \
        libcups2 \
        libpango-1.0-0 \
        libpangocairo-1.0-0 \
        libxkbcommon0 \
        libxshmfence1 \
        fonts-freefont-ttf \
        fonts-liberation \
        fonts-noto \
        fonts-noto-mono \
        fonts-noto-cjk \
        fonts-noto-color-emoji \
        fontconfig \
        ca-certificates \
        curl \
        python3 \
        xdotool \
        xterm \
        openbox \
        x11-apps \
        imagemagick \
        tini \
    && apt-get clean \
    && rm -rf /var/lib/apt/lists/*

# 창 관리자: openbox 하나만. 독/패널/portal 없이 브라우저와 앱 창을 얹는다.
COPY docker/desktop/themerc /usr/share/themes/tabybot/openbox-3/themerc
COPY docker/desktop/rc.xml /etc/xdg/openbox/rc.xml

# camoufox-js fetch가 브라우저를 $HOME/.cache에 받는다. HOME=/app/user는
# 런타임에 볼륨이 마운트되는 경로라 이미지에 넣으면 그대로 가려진다.
# 볼륨 밖 /opt에 두고 심볼릭 링크로 연결한다(엔트리포인트가 없으면 다시 만든다).
# 번들 폰트 2GB 중 리눅스 지문이 쓰는 것만 남긴다(CAMOFOX_OS를 리눅스 밖으로 바꾸면 그 OS 폰트가 없다).
# 지운 파일이 아래 레이어에 남지 않게 설치와 같은 RUN에서 지운다.
# Firefox는 탭마다 웹 콘텐츠 프로세스를 8개까지 나눠 띄운다. 2개로 묶으면 탭 6개 기준 메모리가 3분의 1쯤 준다.
# camoufox.cfg 기본값이라 에이전트가 따로 만든 프로필에도 적용된다.
# 새 페이지는 창 대신 탭으로 연다(scripts/camoufox-tabs.cfg). 뒤에 있는 탭은 그리기를 멈춰 CPU가 크게 준다.
# juggler 코드 모양이 바뀌었으면 패치 스크립트가 빌드를 멈춘다.
# 브라우저 릴리스는 CAMOFOX_BROWSER_RELEASE로 고정한다. 설치 중 postinstall fetch는 건너뛰고,
# 상한을 고정한 뒤 fetch를 따로 돌려 고정된 릴리스(+애드온·GeoIP)를 받는다.
COPY scripts/prune-camoufox-fonts.mjs scripts/patch-camoufox-tabs.mjs scripts/patch-camofox-tabs.mjs scripts/pin-camoufox-version.mjs scripts/camoufox-tabs.cfg /tmp/
RUN mkdir -p /app/user \
    && PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 npm install --global "camofox-browser@${CAMOFOX_VERSION}" \
    && node /tmp/patch-camofox-tabs.mjs "$(npm root --global)/camofox-browser" \
    && node /tmp/pin-camoufox-version.mjs "$(npm root --global)/camofox-browser/node_modules/camoufox-js" "${CAMOFOX_BROWSER_RELEASE}" \
    && node "$(npm root --global)/camofox-browser/node_modules/camoufox-js/dist/__main__.js" fetch \
    && npm cache clean --force \
    && mv /app/user/.cache/camoufox /opt/camoufox \
    && node /tmp/prune-camoufox-fonts.mjs /opt/camoufox "$(npm root --global)/camofox-browser/node_modules/camoufox-js" \
    && printf '\ndefaultPref("dom.ipc.processCount", 2);\n' >> /opt/camoufox/camoufox.cfg \
    && node /tmp/patch-camoufox-tabs.mjs /opt/camoufox \
    && mkdir -p /app/user/.cache \
    && ln -s /opt/camoufox /app/user/.cache/camoufox \
    && rm -rf /tmp/camoufox-* /tmp/node-compile-cache /tmp/prune-camoufox-fonts.mjs /tmp/patch-camoufox-tabs.mjs /tmp/patch-camofox-tabs.mjs /tmp/pin-camoufox-version.mjs

# 모두가 함께 쓰는 브라우저 프로필에 기본으로 넣는 차단 확장(uBlock Origin).
# 버전을 고정해 빌드마다 같은 파일을 쓴다. 런타임에 프로필 extensions/로 복사한다.
ARG UBLOCK_VERSION=1.77.0
RUN mkdir -p /opt/tabybot-addons \
    && curl -fsSL --retry 3 -o "/opt/tabybot-addons/uBlock0@raymondhill.net.xpi" \
        "https://github.com/gorhill/uBlock/releases/download/${UBLOCK_VERSION}/uBlock0_${UBLOCK_VERSION}.firefox.signed.xpi"

# 한글 같은 멀티바이트 입력은 xdotool type이 아니라 X 클립보드에 넣고 붙여넣는다.
# 큰 설치 레이어 뒤에 두어 위 캐시를 깨지 않게 한다.
RUN apt-get update \
    && apt-get install -y --no-install-recommends xclip \
    && apt-get clean \
    && rm -rf /var/lib/apt/lists/*

# 브라우저 아이콘(taby-camoufox)은 창 아이콘과 창 전환에만 쓰인다.
# 목록은 hicolor에 있어야 찾으므로 이 디렉터리에 넣는다(아이콘 캐시 명령은 쓰지 않는다).
RUN mkdir -p /usr/share/icons/hicolor/128x128/apps /usr/share/icons/hicolor/48x48/apps \
    && cp /opt/camoufox/browser/chrome/icons/default/default128.png /usr/share/icons/hicolor/128x128/apps/taby-camoufox.png \
    && convert /opt/camoufox/browser/chrome/icons/default/default48.png /usr/share/icons/hicolor/48x48/apps/taby-camoufox.png

COPY package.json package-lock.json* ./
RUN npm ci --omit=dev && npm cache clean --force

# 공유 X 디스플레이: 웹 "컴퓨터" 뷰가 이 화면을 스트리밍한다.
# DISPLAY/CAMOFOX_HEADLESS는 런타임 전용이라 하단에 두어 앞 레이어 캐시를 보존한다.
ENV DISPLAY=:99
ENV CAMOFOX_HEADLESS=false
# camofox의 유휴 정리는 API 액세스 기준. 화면 조작(xdotool)은 API를 타지 않아
# 쓰는 중에도 30분 만에 세션 만료/서버 종료가 일어난다. 봇 브라우저가 닫히지 않게 7일로.
ENV CAMOFOX_IDLE_TIMEOUT_MS=3153600000000
ENV CAMOFOX_IDLE_EXIT_TIMEOUT_MS=3153600000000
ENV CAMOFOX_SESSION_TIMEOUT=3153600000000

COPY codes ./codes

COPY docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
RUN chmod +x /usr/local/bin/docker-entrypoint.sh

ENTRYPOINT ["tini", "--", "docker-entrypoint.sh"]
CMD ["start"]
