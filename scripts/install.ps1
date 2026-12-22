$ErrorActionPreference = "Stop"

function Show-Usage {
    Write-Host @"
Install or update tabyBot with Docker Desktop on Windows.

  irm https://raw.githubusercontent.com/gpdir16/tabyBot/main/scripts/install.ps1 | iex

Docker Desktop must be installed and running with Linux containers.

Optional environment variables:
  TABYBOT_HOME       Install folder (default: %USERPROFILE%\.tabybot)
  TABYBOT_IMAGE      Docker image (default: ghcr.io/gpdir16/tabybot:latest)
  TABYBOT_PORT       Host port (default: 8999)
  TABYBOT_BIND       Host interface (default: 0.0.0.0; use 127.0.0.1 for this machine only)
"@
}

if ($args -contains "-h" -or $args -contains "--help") {
    Show-Usage
    exit 0
}

function Fail([string]$Message) {
    Write-Host "Error: $Message" -ForegroundColor Red
    exit 1
}

function Write-Step([string]$Message) {
    Write-Host "==> $Message"
}

function Write-Utf8File([string]$Path, [string]$Content) {
    $encoding = New-Object System.Text.UTF8Encoding($false)
    [System.IO.File]::WriteAllText($Path, $Content, $encoding)
}

function Invoke-Docker {
    param(
        [string[]]$DockerArgs,
        [switch]$Quiet
    )
    $previous = $ErrorActionPreference
    $ErrorActionPreference = "Continue"
    try {
        if ($Quiet) {
            $output = & docker @DockerArgs 2>$null
        } else {
            $output = & docker @DockerArgs 2>&1
        }
        $code = $LASTEXITCODE
    } finally {
        $ErrorActionPreference = $previous
    }
    if (-not $Quiet -and $output) {
        $output | ForEach-Object { Write-Host $_ }
    }
    return [pscustomobject]@{
        Code = $code
        Output = @($output)
    }
}

function Read-EnvValue([string]$Path, [string]$Key) {
    if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) {
        return ""
    }
    $value = ""
    foreach ($line in [System.IO.File]::ReadAllLines($Path)) {
        $match = [regex]::Match($line, "^\s*" + [regex]::Escape($Key) + "=(.*)$")
        if (-not $match.Success) {
            continue
        }
        $raw = $match.Groups[1].Value.Trim()
        if ($raw.Length -ge 2) {
            $first = $raw.Substring(0, 1)
            $last = $raw.Substring($raw.Length - 1, 1)
            if (($first -eq '"' -and $last -eq '"') -or ($first -eq "'" -and $last -eq "'")) {
                $raw = $raw.Substring(1, $raw.Length - 2)
            }
        }
        $value = $raw
    }
    return $value
}

function ConvertTo-YamlSingleQuoted([string]$Value) {
    return "'" + $Value.Replace("'", "''") + "'"
}

function Get-DockerDesktopPath {
    $candidates = @()
    if ($env:ProgramFiles) {
        $candidates += (Join-Path $env:ProgramFiles "Docker\Docker\Docker Desktop.exe")
    }
    if (${env:ProgramFiles(x86)}) {
        $candidates += (Join-Path ${env:ProgramFiles(x86)} "Docker\Docker\Docker Desktop.exe")
    }
    if ($env:LOCALAPPDATA) {
        $candidates += (Join-Path $env:LOCALAPPDATA "Docker\Docker Desktop.exe")
    }
    foreach ($candidate in $candidates) {
        if (Test-Path -LiteralPath $candidate -PathType Leaf) {
            return $candidate
        }
    }
    return $null
}

function Wait-ForDocker {
    $waited = 0
    $max = 180
    Write-Host -NoNewline "==> Waiting for Docker"
    while ($waited -lt $max) {
        if ((Invoke-Docker -DockerArgs @("info") -Quiet).Code -eq 0) {
            Write-Host ""
            return
        }
        Start-Sleep -Seconds 3
        $waited += 3
        Write-Host -NoNewline "."
        if (($waited % 15) -eq 0) {
            $desktop = Get-DockerDesktopPath
            if ($desktop) {
                Start-Process -FilePath $desktop -ErrorAction SilentlyContinue
            }
        }
    }
    Write-Host ""
    Fail "Docker is not ready. Start Docker Desktop, wait until it is running, then run this installer again."
}

function Ensure-Docker {
    $command = Get-Command docker -ErrorAction SilentlyContinue
    if (-not $command) {
        Fail "Docker Desktop is required. Install Docker Desktop, start it with Linux containers, then run this installer again: https://www.docker.com/products/docker-desktop/"
    }
    if ((Invoke-Docker -DockerArgs @("info") -Quiet).Code -eq 0) {
        return
    }
    Write-Host "Docker is installed but not running. Starting Docker Desktop..."
    $desktop = Get-DockerDesktopPath
    if ($desktop) {
        Start-Process -FilePath $desktop -ErrorAction SilentlyContinue
    }
    Wait-ForDocker
}

function Get-LanAddresses {
    $addresses = @()
    try {
        foreach ($network in [System.Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces()) {
            if ($network.OperationalStatus -ne [System.Net.NetworkInformation.OperationalStatus]::Up) {
                continue
            }
            if ($network.NetworkInterfaceType -eq [System.Net.NetworkInformation.NetworkInterfaceType]::Loopback) {
                continue
            }
            foreach ($unicast in $network.GetIPProperties().UnicastAddresses) {
                if ($unicast.Address.AddressFamily -ne [System.Net.Sockets.AddressFamily]::InterNetwork) {
                    continue
                }
                if ([System.Net.IPAddress]::IsLoopback($unicast.Address)) {
                    continue
                }
                $addresses += $unicast.Address.ToString()
            }
        }
    } catch {
        return @()
    }
    return @($addresses | Select-Object -Unique)
}

function Write-AccessInfo([string]$Port, [string]$Bind) {
    Write-Host "  Open http://localhost:${Port} in your browser."
    if ($Bind -eq "localhost" -or $Bind -eq "::1" -or $Bind -like "127.*") {
        return
    }
    $addresses = @()
    if ($Bind -eq "0.0.0.0" -or $Bind -eq "::") {
        $addresses = Get-LanAddresses
    } else {
        $addresses = @($Bind)
    }
    foreach ($address in $addresses) {
        if ($address -match ":") {
            Write-Host "  LAN access: http://[${address}]:${Port}"
        } else {
            Write-Host "  LAN access: http://${address}:${Port}"
        }
    }
    if ($addresses.Count -gt 0) {
        Write-Host "  Reachable from your network (${Bind}). Create an account on the first-visit screen to require sign-in."
    }
}

function Main {
    $defaultHome = Join-Path ([Environment]::GetFolderPath("UserProfile")) ".tabybot"
    $installDir = if ($env:TABYBOT_HOME -and $env:TABYBOT_HOME.Trim()) { $env:TABYBOT_HOME.Trim() } else { $defaultHome }
    $installDir = [System.IO.Path]::GetFullPath($installDir)
    $image = if ($env:TABYBOT_IMAGE -and $env:TABYBOT_IMAGE.Trim()) { $env:TABYBOT_IMAGE.Trim() } else { "ghcr.io/gpdir16/tabybot:latest" }
    $composeFile = Join-Path $installDir "docker-compose.yml"
    $envFile = Join-Path $installDir ".env"

    Ensure-Docker

    $osType = ((Invoke-Docker -DockerArgs @("info", "--format", "{{.OSType}}") -Quiet).Output -join "").Trim().ToLowerInvariant()
    if ($osType -and $osType -ne "linux") {
        Fail "Docker Desktop is using Windows containers. Switch it to Linux containers and run this installer again."
    }
    if ((Invoke-Docker -DockerArgs @("compose", "version") -Quiet).Code -ne 0) {
        Fail "Docker Compose is not available. Update Docker Desktop and run this installer again."
    }

    $existing = Test-Path -LiteralPath $envFile -PathType Leaf
    if ($existing) {
        Write-Step "Updating tabyBot"
    } else {
        Write-Step "Installing tabyBot"
    }

    $storedPort = Read-EnvValue $envFile "TABYBOT_PORT"
    $storedBind = Read-EnvValue $envFile "TABYBOT_BIND"
    $port = if ($env:TABYBOT_PORT -and $env:TABYBOT_PORT.Trim()) { $env:TABYBOT_PORT.Trim() } elseif ($storedPort) { $storedPort } else { "8999" }
    if ($port -notmatch "^\d+$") {
        $port = "8999"
    }
    $bind = if ($env:TABYBOT_BIND -and $env:TABYBOT_BIND.Trim()) { $env:TABYBOT_BIND.Trim() } elseif ($storedBind) { $storedBind } else { "0.0.0.0" }
    if ($bind -notmatch "^[0-9A-Za-z.:-]+$") {
        $bind = "0.0.0.0"
    }

    $homePosix = $installDir.Replace("\", "/")
    $homeEscaped = $homePosix.Replace('$', '$$')
    $homeCompose = ConvertTo-YamlSingleQuoted $homeEscaped
    $imageCompose = ConvertTo-YamlSingleQuoted $image.Replace('$', '$$')
    $composeLines = @(
        "services:",
        "    tabybot:",
        "        image: $imageCompose",
        "        container_name: tabybot",
        "        environment:",
        "            TABYBOT_MODE: docker",
        "            TABYBOT_HOME: $homeCompose",
        "            TABYBOT_DOCKER_SHELL: `${TABYBOT_DOCKER_SHELL:-docker}",
        "            CAMOFOX_HOST: 127.0.0.1",
        "            CAMOFOX_PORT: 9377",
        "            CAMOFOX_AUTH_MODE: disabled",
        "            CAMOFOX_HEADLESS: `"false`"",
        "            CAMOFOX_HUMANIZE: `"true`"",
        "            CAMOFOX_PROFILES_DIR: /app/user/system/camofox/profiles",
        "            CAMOFOX_COOKIES_DIR: /app/user/system/camofox/cookies",
        "            CAMOFOX_DOWNLOADS_DIR: /app/user/system/camofox/downloads",
        "            CAMOFOX_TRACES_DIR: /app/user/system/camofox/traces",
        "        volumes:",
        "            - tabybot-user:/app/user",
        "        restart: unless-stopped",
        "        ports:",
        '            - "${TABYBOT_BIND:-0.0.0.0}:${TABYBOT_PORT:-8999}:8999"',
        "",
        "volumes:",
        "    tabybot-user:"
    )
    $envLines = @(
        "TABYBOT_MODE=docker",
        "TABYBOT_DOCKER_SHELL=docker",
        "TABYBOT_HOME=`"$homeEscaped`"",
        "TABYBOT_PORT=$port",
        "TABYBOT_BIND=$bind"
    )

    New-Item -ItemType Directory -Force -Path $installDir | Out-Null
    Write-Utf8File $composeFile (($composeLines -join "`n") + "`n")
    Write-Utf8File $envFile (($envLines -join "`n") + "`n")

    Write-Step "Downloading tabyBot"
    $pulled = $false
    for ($attempt = 1; $attempt -le 3; $attempt++) {
        if ((Invoke-Docker -DockerArgs @("compose", "-f", $composeFile, "pull")).Code -eq 0) {
            $pulled = $true
            break
        }
        if ($attempt -lt 3) {
            Write-Host "    Retrying ($attempt/3)..."
            Start-Sleep -Seconds 5
        }
    }
    if (-not $pulled) {
        if ((Invoke-Docker -DockerArgs @("image", "inspect", $image) -Quiet).Code -eq 0) {
            Write-Host "    (using cached copy)"
        } else {
            Fail "Could not download tabyBot. Check your internet connection and that Docker Desktop is running, then run this installer again."
        }
    }

    Write-Step "Starting tabyBot"
    $up = Invoke-Docker -DockerArgs @("compose", "-f", $composeFile, "up", "-d")
    if ($up.Code -ne 0) {
        Fail "Could not start tabyBot. Check that port $port is free, then run this installer again."
    }

    Write-Host -NoNewline "==> Confirming startup"
    $running = $false
    for ($waited = 0; $waited -lt 20; $waited += 2) {
        $namesResult = Invoke-Docker -DockerArgs @("ps", "--filter", "name=tabybot", "--format", "{{.Names}}") -Quiet
        $names = @(($namesResult.Output -join "`n") -split "\r?\n" | Where-Object { $_ })
        if ($names -contains "tabybot") {
            $running = $true
            break
        }
        Start-Sleep -Seconds 2
        Write-Host -NoNewline "."
    }
    Write-Host ""
    if (-not $running) {
        Write-Host "Warning: tabyBot may not be running yet. Recent logs:"
        Invoke-Docker -DockerArgs @("logs", "--tail", "20", "tabybot")
    } else {
        Write-Host "Done. tabyBot is running (docker)."
    }

    Write-Host "  Install folder: $installDir"
    Write-AccessInfo $port $bind
}

Main
