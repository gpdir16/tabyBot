#!/usr/bin/env bash
set -euo pipefail

INSTALLER_URL_DEFAULT="https://raw.githubusercontent.com/gpdir16/tabyBot/main/scripts/install.sh"

bootstrap_tty_installer() {
    if [ -n "${TABYBOT_INSTALL_REEXEC:-}" ]; then
        return 0
    fi
    if [ -t 0 ]; then
        return 0
    fi
    # -r 테스트는 tty가 없는 샌드박스에서도 참이 될 수 있다. 실제로 열어본다.
    if ! (exec 3<>/dev/tty) 2>/dev/null; then
        echo "Error: This installer needs an interactive terminal." >&2
        exit 1
    fi
    local url="${TABYBOT_INSTALLER_URL:-${INSTALLER_URL_DEFAULT}}"
    local tmp
    tmp="$(mktemp -t tabybot-install.XXXXXX.sh)"
    chmod 700 "${tmp}"
    if ! curl -fsSL "${url}" -o "${tmp}"; then
        rm -f "${tmp}"
        echo "Error: Could not download installer (${url})" >&2
        exit 1
    fi
    exec env TABYBOT_INSTALL_REEXEC=1 bash "${tmp}" "$@" 0</dev/tty
}
bootstrap_tty_installer "$@"

REPO_OWNER="gpdir16"
IMAGE_DEFAULT="ghcr.io/${REPO_OWNER}/tabybot:latest"
INSTALL_DIR="${TABYBOT_HOME:-${HOME}/.tabybot}"
LEGACY_APP_DIR="${INSTALL_DIR}/app"
COMPOSE_FILE="${INSTALL_DIR}/docker-compose.yml"
ENV_FILE="${INSTALL_DIR}/.env"
LAUNCHD_LABEL="io.tabybot"

DOCKER_SHELL="docker"
TABYBOT_LANG_RESOLVED=""
INSTALL_USER="${USER:-$(id -un 2>/dev/null || true)}"

resolve_lang() {
    if [ -n "${TABYBOT_LANG_RESOLVED}" ]; then
        return
    fi
    local lang="${TABYBOT_LANG:-}"
    if [ -z "${lang}" ]; then
        case "${LANG:-${LC_ALL:-}}" in
            ko*|KO*) lang=ko ;;
            *) lang=en ;;
        esac
    fi
    case "${lang}" in
        ko|ko_KR|korean) TABYBOT_LANG_RESOLVED=ko ;;
        *) TABYBOT_LANG_RESOLVED=en ;;
    esac
}

is_ko() {
    resolve_lang
    [ "${TABYBOT_LANG_RESOLVED}" = ko ]
}

usage() {
    cat <<EOF
Install or update tabyBot in Docker.

  curl -fsSL ${INSTALLER_URL_DEFAULT} | bash

Optional:
  TABYBOT_PORT=8999          (host port; container always listens on 8999)
  TABYBOT_BIND=0.0.0.0       (host interface; default listens on all interfaces.
                              Use 127.0.0.1 for this machine only)
Language: TABYBOT_LANG=ko|en  (default: en, or ko if LANG is Korean)
EOF
}

die() {
    if is_ko; then
        echo "오류: $*" >&2
    else
        echo "Error: $*" >&2
    fi
    exit 1
}

can_prompt_user() {
    [ -t 0 ] && [ -t 1 ] && return 0
    (exec 3<>/dev/tty) 2>/dev/null
}

say_user() {
    # $( ) 캡처 안에서는 stdout이 파이프라서 반환값이 오염된다. 그래서 /dev/tty로 보낸다.
    if (exec 3<>/dev/tty) 2>/dev/null; then
        printf '%s\n' "$@" >/dev/tty 2>/dev/null || true
    elif [ -t 1 ]; then
        printf '%s\n' "$@"
    fi
}

read_user_line() {
    local __var_name="$1"
    local prompt="${2:-}"
    local line

    if (exec 3<>/dev/tty) 2>/dev/null; then
        if [ -n "${prompt}" ]; then printf '%s' "${prompt}" >/dev/tty 2>/dev/null || true; fi
        IFS= read -r line </dev/tty 2>/dev/null || return 1
    elif [ -t 0 ]; then
        # stdout이 $( ) 캡처면 -t 1이 거짓: 캡처 오염 없이 프롬프트를 삼킨다.
        [ -n "${prompt}" ] && [ -t 1 ] && printf '%s' "${prompt}"
        IFS= read -r line || return 1
    else
        return 1
    fi
    printf -v "${__var_name}" '%s' "${line}"
}

prompt_yes_no() {
    local prompt="$1"
    local default="${2:-y}"
    local hint reply

    if [ "${TABYBOT_AUTO_INSTALL_DOCKER:-}" = "1" ]; then
        return 0
    fi
    if ! can_prompt_user; then
        return 1
    fi

    if [ "${default}" = y ]; then hint="Y/n"; else hint="y/N"; fi

    while true; do
        if ! read_user_line reply "${prompt} [${hint}] "; then
            return 1
        fi
        reply="$(printf '%s' "${reply}" | tr '[:upper:]' '[:lower:]')"
        [ -z "${reply}" ] && reply="${default}"
        case "${reply}" in
            y|yes) return 0 ;;
            n|no) return 1 ;;
        esac
    done
}

docker_daemon_ok() {
    if command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1; then
        DOCKER_SHELL="docker"
        return 0
    fi
    if command -v docker >/dev/null 2>&1 && command -v sudo >/dev/null 2>&1 && sudo docker info >/dev/null 2>&1; then
        DOCKER_SHELL="sudo docker"
        return 0
    fi
    return 1
}

start_docker_daemon() {
    case "$(uname -s)" in
        Darwin)
            [ -d "/Applications/Docker.app" ] && open -a Docker >/dev/null 2>&1 || true
            ;;
        Linux)
            if command -v systemctl >/dev/null 2>&1; then
                if [ "$(id -u)" -eq 0 ]; then
                    systemctl start docker 2>/dev/null || true
                elif command -v sudo >/dev/null 2>&1; then
                    sudo systemctl start docker 2>/dev/null || true
                fi
            fi
            ;;
    esac
}

wait_for_docker() {
    local waited=0 max=180
    if is_ko; then printf '==> Docker가 준비될 때까지 기다리는 중'; else printf '==> Waiting for Docker'; fi
    while [ "${waited}" -lt "${max}" ]; do
        if docker_daemon_ok; then
            printf '\n'
            return 0
        fi
        sleep 3
        waited=$((waited + 3))
        printf '.'
        [ $((waited % 30)) -eq 0 ] && printf ' %ds' "${waited}"
        [ $((waited % 15)) -eq 0 ] && start_docker_daemon
    done
    printf '\n'
    if is_ko; then
        die "Docker가 준비되지 않았습니다. Docker Desktop을 연 뒤 다시 실행하세요."
    else
        die "Docker is not ready. Start Docker Desktop, then run this installer again."
    fi
}

install_docker_linux() {
    if is_ko; then echo "==> Linux에 Docker 설치 중..."; else echo "==> Installing Docker on Linux..."; fi
    local script
    script="$(mktemp)"
    curl -fsSL https://get.docker.com -o "${script}"
    if [ "$(id -u)" -eq 0 ]; then
        sh "${script}"
    elif command -v sudo >/dev/null 2>&1; then
        sudo sh "${script}"
    else
        rm -f "${script}"
        die "sudo is required to install Docker."
    fi
    rm -f "${script}"
    if command -v systemctl >/dev/null 2>&1; then
        if [ "$(id -u)" -eq 0 ]; then systemctl enable --now docker 2>/dev/null || true
        else sudo systemctl enable --now docker 2>/dev/null || true; fi
    fi
    if [ "$(id -u)" -ne 0 ] && command -v sudo >/dev/null 2>&1 && [ -n "${INSTALL_USER}" ]; then
        if ! id -nG "${INSTALL_USER}" 2>/dev/null | tr ' ' '\n' | grep -qx docker; then
            sudo usermod -aG docker "${INSTALL_USER}" 2>/dev/null || true
        fi
    fi
}

ensure_homebrew() {
    command -v brew >/dev/null 2>&1 && return 0
    if ! prompt_yes_no "$(if is_ko; then echo "Homebrew를 설치할까요?"; else echo "Install Homebrew now?"; fi)" y; then
        die "$(if is_ko; then echo "Docker Desktop을 설치한 뒤 다시 실행하세요."; else echo "Install Docker Desktop, then retry."; fi)"
    fi
    NONINTERACTIVE=1 /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"
    if [ -x /opt/homebrew/bin/brew ]; then eval "$(/opt/homebrew/bin/brew shellenv)"; fi
    if [ -x /usr/local/bin/brew ]; then eval "$(/usr/local/bin/brew shellenv)"; fi
    command -v brew >/dev/null 2>&1 || die "Homebrew not on PATH. Open a new terminal and retry."
}

install_docker_macos() {
    ensure_homebrew
    if is_ko; then echo "==> Docker Desktop 설치 중..."; else echo "==> Installing Docker Desktop..."; fi
    brew install --cask docker
    open -a Docker >/dev/null 2>&1 || true
}

install_docker_engine() {
    case "$(uname -s)" in
        Linux) install_docker_linux ;;
        Darwin) install_docker_macos ;;
        *) die "$(if is_ko; then echo "Linux/macOS만 지원합니다."; else echo "Linux and macOS only."; fi)" ;;
    esac
}

ensure_docker() {
    docker_daemon_ok && return 0
    if command -v docker >/dev/null 2>&1; then
        if is_ko; then echo "Docker가 꺼져 있습니다. 켜는 중..."; else echo "Docker is installed but not running. Starting..."; fi
        start_docker_daemon
        wait_for_docker && return 0
    fi
    if is_ko; then
        echo "Docker가 없습니다."
        prompt_text="지금 Docker를 설치할까요?"
    else
        echo "Docker is not installed."
        prompt_text="Install Docker now?"
    fi
    prompt_yes_no "${prompt_text}" y || die "$(if is_ko; then echo "Docker가 필요합니다."; else echo "Docker is required."; fi)"
    install_docker_engine
    wait_for_docker
}

compose_cmd() {
    if ${DOCKER_SHELL} compose version >/dev/null 2>&1; then
        echo "${DOCKER_SHELL} compose"
    elif command -v docker-compose >/dev/null 2>&1; then
        [ "${DOCKER_SHELL}" = "sudo docker" ] && echo "sudo docker-compose" || echo "docker-compose"
    else
        die "$(if is_ko; then echo "Docker Compose를 찾을 수 없습니다."; else echo "Docker Compose not found."; fi)"
    fi
}

is_installed() {
    [ -f "${ENV_FILE}" ] && return 0
    [ -f "${COMPOSE_FILE}" ] && return 0
    return 1
}

regex_escape() {
    printf '%s' "$1" | sed 's/[][\\.*^$()+?{|}]/\\&/g'
}

stop_local_runtime() {
    local index_pattern
    index_pattern="$(regex_escape "${LEGACY_APP_DIR}/codes/index.js")"
    case "$(uname -s)" in
        Darwin)
            launchctl bootout "gui/$(id -u)/${LAUNCHD_LABEL}" 2>/dev/null || true
            ;;
        Linux)
            systemctl --user stop tabybot.service 2>/dev/null || true
            ;;
    esac
    pkill -f "${index_pattern}" 2>/dev/null || true
}

uninstall_local_service() {
    stop_local_runtime
    case "$(uname -s)" in
        Darwin)
            rm -f "${HOME}/Library/LaunchAgents/${LAUNCHD_LABEL}.plist"
            ;;
        Linux)
            if command -v systemctl >/dev/null 2>&1; then
                systemctl --user disable --now tabybot.service 2>/dev/null || true
                rm -f "${HOME}/.config/systemd/user/tabybot.service"
                systemctl --user daemon-reload 2>/dev/null || true
            fi
            ;;
    esac
}

legacy_local_install() {
    [ -f "${ENV_FILE}" ] || return 1
    local mode
    mode="$(env_file_value TABYBOT_MODE)"
    mode="$(strip_env_scalar "${mode}" | tr '[:upper:]' '[:lower:]')"
    [ "${mode}" = "local" ]
}

migrate_legacy_local_install() {
    legacy_local_install || return 0
    if is_ko; then
        echo "==> 기존 로컬 설치를 중지하고 Docker 설치로 전환합니다"
        echo "  로컬 데이터는 ${INSTALL_DIR}/user에 그대로 남아 있습니다."
    else
        echo "==> Stopping the local install and switching to Docker"
        echo "  Local data stays in ${INSTALL_DIR}/user."
    fi
    uninstall_local_service
}

verify_install() {
    local waited=0 max=20 running=false
    if is_ko; then printf '==> 실행 상태 확인 중'; else printf '==> Confirming startup'; fi
    while [ "${waited}" -lt "${max}" ]; do
        running=false
        if docker_daemon_ok && ${DOCKER_SHELL} ps --filter name=tabybot --format '{{.Names}}' 2>/dev/null | grep -qx tabybot; then
            running=true
        fi
        if [ "${running}" = true ]; then
            printf '\n'
            return 0
        fi
        sleep 2
        waited=$((waited + 2))
        printf '.'
    done
    printf '\n'
    if is_ko; then
        echo "⚠ tabyBot가 아직 실행 중이 아닐 수 있습니다. 로그: ${INSTALL_DIR}/logs/"
        [ -f "${INSTALL_DIR}/logs/stderr.log" ] && tail -n 5 "${INSTALL_DIR}/logs/stderr.log" 2>/dev/null || true
    else
        echo "⚠ tabyBot may not be running yet. Logs: ${INSTALL_DIR}/logs/"
        [ -f "${INSTALL_DIR}/logs/stderr.log" ] && tail -n 5 "${INSTALL_DIR}/logs/stderr.log" 2>/dev/null || true
    fi
    return 1
}

trim_path() {
    local p="$1"
    p="${p#"${p%%[![:space:]]*}"}"
    p="${p%"${p##*[![:space:]]}"}"
    printf '%s' "${p}"
}

strip_env_scalar() {
    local value="$1"
    value="${value#"${value%%[![:space:]]*}"}"
    value="${value%"${value##*[![:space:]]}"}"
    if [ "${value#\"}" != "${value}" ] && [ "${value%\"}" != "${value}" ]; then
        value="${value#\"}"
        value="${value%\"}"
    elif [ "${value#\'}" != "${value}" ] && [ "${value%\'}" != "${value}" ]; then
        value="${value#\'}"
        value="${value%\'}"
    fi
    printf '%s' "${value}"
}

env_file_value() {
    # grep은 매치가 없으면 1을 반환한다. || true가 없으면 pipefail+set -e 때문에 스크립트가 조용히 종료된다.
    local key="$1"
    [ -f "${ENV_FILE}" ] || return 0
    grep "^${key}=" "${ENV_FILE}" 2>/dev/null | tail -1 | cut -d= -f2- || true
}

write_compose() {
    local image="$1"
    local install_dir_escaped
    install_dir_escaped="$(yaml_escape_double "${INSTALL_DIR}")"
    mkdir -p "${INSTALL_DIR}"
    cat >"${COMPOSE_FILE}" <<EOF
services:
    tabybot:
        image: ${image}
        container_name: tabybot
        environment:
            TABYBOT_MODE: docker
            TABYBOT_HOME: "${install_dir_escaped}"
            TABYBOT_DOCKER_SHELL: \${TABYBOT_DOCKER_SHELL:-docker}
            CAMOFOX_HOST: 127.0.0.1
            CAMOFOX_PORT: 9377
            CAMOFOX_AUTH_MODE: disabled
            CAMOFOX_HEADLESS: "false"
            CAMOFOX_HUMANIZE: "true"
            CAMOFOX_PROFILES_DIR: /app/user/camofox/profiles
            CAMOFOX_COOKIES_DIR: /app/user/camofox/cookies
            CAMOFOX_DOWNLOADS_DIR: /app/user/camofox/downloads
            CAMOFOX_TRACES_DIR: /app/user/camofox/traces
        volumes:
            - tabybot-user:/app/user
        restart: unless-stopped
        ports:
            - "\${TABYBOT_BIND:-0.0.0.0}:\${TABYBOT_PORT:-8999}:8999"

volumes:
    tabybot-user:
EOF
}

write_env_quoted() {
    local key="$1" value="$2"
    value="${value//\\/\\\\}"
    value="${value//\"/\\\"}"
    value="${value//\$/\\$}"
    value="${value//\`/\\\`}"
    printf '%s="%s"\n' "${key}" "${value}"
}

yaml_escape_double() {
    local value="$1"
    value="${value//\\/\\\\}"
    value="${value//\"/\\\"}"
    printf '%s' "${value}"
}

write_env() {
    local existing_port="" existing_bind=""
    umask 077
    if [ -f "${ENV_FILE}" ]; then
        existing_port="$(env_file_value TABYBOT_PORT)"
        existing_port="$(strip_env_scalar "${existing_port}")"
        existing_bind="$(env_file_value TABYBOT_BIND)"
        existing_bind="$(strip_env_scalar "${existing_bind}")"
        if [ -z "${existing_bind}" ]; then
            existing_bind="$(env_file_value TABYBOT_HOST)"
            existing_bind="$(strip_env_scalar "${existing_bind}")"
        fi
    fi
    if [ -n "${TABYBOT_PORT:-}" ]; then
        existing_port="${TABYBOT_PORT}"
    fi
    if [ -n "${TABYBOT_BIND:-}" ]; then
        existing_bind="${TABYBOT_BIND}"
    fi
    case "${existing_port}" in
        ''|*[!0-9]*) existing_port="" ;;
    esac
    case "${existing_bind}" in
        ''|*[!0-9A-Za-z.:-]*) existing_bind="" ;;
    esac
    {
        printf 'TABYBOT_MODE=docker\n'
        write_env_quoted TABYBOT_DOCKER_SHELL "${DOCKER_SHELL}"
        write_env_quoted TABYBOT_HOME "${INSTALL_DIR}"
        if [ -n "${existing_port}" ]; then
            printf 'TABYBOT_PORT=%s\n' "${existing_port}"
        fi
        printf 'TABYBOT_BIND=%s\n' "${existing_bind:-0.0.0.0}"
    } >"${ENV_FILE}"
    chmod 600 "${ENV_FILE}"
}

pull_image() {
    local compose="$1" image="$2"
    local attempt=1 max_attempts=3

    if is_ko; then echo "==> 설치 파일 받는 중..."; else echo "==> Downloading tabyBot..."; fi

    while [ "${attempt}" -le "${max_attempts}" ]; do
        if ${compose} -f "${COMPOSE_FILE}" pull; then
            return 0
        fi
        if [ "${attempt}" -lt "${max_attempts}" ]; then
            if is_ko; then echo "    다시 시도 중 (${attempt}/${max_attempts})..."; else echo "    Retrying (${attempt}/${max_attempts})..."; fi
            sleep 5
        fi
        attempt=$((attempt + 1))
    done

    if ${DOCKER_SHELL} image inspect "${image}" >/dev/null 2>&1; then
        if is_ko; then echo "    (이미 받아 둔 파일 사용)"; else echo "    (using cached copy)"; fi
        return 0
    fi

    if is_ko; then
        die "설치 파일을 받지 못했습니다.
- Wi-Fi나 인터넷 연결을 확인하세요.
- Docker Desktop이 켜져 있는지 확인하세요.
- 1~2분 뒤 같은 설치 명령을 다시 실행해 보세요.
- 계속 안 되면: https://github.com/gpdir16/tabyBot/issues"
    else
        die "Could not download tabyBot.
- Check your internet connection.
- Make sure Docker Desktop is running.
- Run the same install command again in a minute or two.
- Still stuck? https://github.com/gpdir16/tabyBot/issues"
    fi
}

deploy_tabybot_docker() {
    local image="$1" compose

    ensure_docker
    compose="$(compose_cmd)"
    write_compose "${image}"
    write_env
    cd "${INSTALL_DIR}"
    pull_image "${compose}" "${image}"
    if is_ko; then echo "==> 실행 중..."; else echo "==> Starting..."; fi
    ${compose} -f "${COMPOSE_FILE}" up -d
    verify_install || true
}

lan_ip() {
    case "$(uname -s)" in
        Darwin)
            ipconfig getifaddr en0 2>/dev/null || ipconfig getifaddr en1 2>/dev/null || true
            ;;
        Linux)
            ip route get 1.1.1.1 2>/dev/null | awk '{for(i=1;i<=NF;i++) if($i=="src"){print $(i+1);exit}}' \
                || hostname -I 2>/dev/null | awk 'NF {print $1; exit}' || true
            ;;
    esac
}

print_access_info() {
    local port bind ip
    port="$(env_file_value TABYBOT_PORT)"
    port="$(strip_env_scalar "${port}")"
    port="${port:-8999}"
    if is_ko; then
        echo "  브라우저에서 http://localhost:${port} 를 여세요."
    else
        echo "  Open http://localhost:${port} in your browser."
    fi
    bind="$(env_file_value TABYBOT_BIND)"
    bind="$(strip_env_scalar "${bind}")"
    bind="${bind:-0.0.0.0}"
    case "${bind}" in
        127.*|localhost|::1) return 0 ;;
        0.0.0.0|::|"")
            ip="$(lan_ip)" ;;
        *)
            ip="${bind}" ;;
    esac
    if [ -n "${ip}" ]; then
        if is_ko; then echo "  외부 접속: http://${ip}:${port}"; else echo "  LAN access: http://${ip}:${port}"; fi
    fi
    if is_ko; then
        echo "  ⚠ 외부 접속이 열려 있습니다(${bind}). 첫 접속 화면에서 계정을 만들어 로그인을 요구하는 걸 권장합니다."
    else
        echo "  ⚠ Reachable from your network (${bind}). Create an account on the first-visit screen to require sign-in."
    fi
}

main() {
    resolve_lang
    local image="${TABYBOT_IMAGE:-${IMAGE_DEFAULT}}"

    if [ "${1:-}" = "-h" ] || [ "${1:-}" = "--help" ]; then
        usage
        exit 0
    fi

    local requested_mode="${TABYBOT_MODE:-}"
    requested_mode="$(printf '%s' "${requested_mode}" | tr '[:upper:]' '[:lower:]')"
    if [ -n "${requested_mode}" ] && [ "${requested_mode}" != "docker" ]; then
        if [ "${requested_mode}" = "local" ]; then
            die "$(if is_ko; then echo "로컬 설치 방식은 제거되었습니다. Docker로 설치하거나 개발용으로 저장소에서 직접 실행하세요."; else echo "Local install was removed. Install with Docker, or run from source in development mode."; fi)"
        fi
        die "$(if is_ko; then echo "지원하지 않는 TABYBOT_MODE=${requested_mode}입니다. Docker 설치만 지원합니다."; else echo "Unsupported TABYBOT_MODE=${requested_mode}. Only Docker install is supported."; fi)"
    fi

    local updating=false
    if is_installed; then
        updating=true
        if is_ko; then echo "==> tabyBot 업데이트 중..."; else echo "==> Updating tabyBot..."; fi
    else
        if is_ko; then echo "==> tabyBot 설치 중..."; else echo "==> Installing tabyBot..."; fi
    fi

    migrate_legacy_local_install
    deploy_tabybot_docker "${image}"

    echo ""
    if [ "${updating}" = true ]; then
        if is_ko; then echo "완료. tabyBot 실행 중입니다."; else echo "Done. tabyBot is running."; fi
    else
        if is_ko; then echo "설치 완료."; else echo "Install complete."; fi
    fi
    print_access_info
}

main "$@"
