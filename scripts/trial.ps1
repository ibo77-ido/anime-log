#Requires -Version 7.4
param([ValidateSet('start', 'status', 'stop')][string]$Action = 'start', [switch]$LocalOnly)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$stateDir = Join-Path $env:LOCALAPPDATA 'AnimeLogTrial'
$statePath = Join-Path $stateDir 'current.json'
$state = if (Test-Path -LiteralPath $statePath) { Get-Content -Raw -LiteralPath $statePath | ConvertFrom-Json }

function Find-TrialProcess($idToCheck, $name, $marker) {
    $process = Get-CimInstance Win32_Process -Filter "ProcessId = $([int]$idToCheck)"
    if ($process.Name -eq $name -and $process.CommandLine -and $process.CommandLine.Contains($marker)) { $process }
}

if ($state) {
    $origin = Find-TrialProcess $state.originPid 'node.exe' "--trial-id=$($state.id)"
    $tunnel = if ($state.tunnelPid) { Find-TrialProcess $state.tunnelPid 'cloudflared.exe' (Join-Path $state.dir 'cloudflared.log') }
    if ($Action -eq 'stop') {
        foreach ($process in @($tunnel, $origin)) {
            if ($process) { Stop-Process -Id $process.ProcessId }
        }
        Remove-Item -LiteralPath $statePath
        Write-Output '试用隧道已关闭，常驻服务不受影响。'
        return
    }
    if ($origin -and ($tunnel -or $state.localOnly)) {
        [pscustomobject]@{ URL = $state.url; Logs = $state.dir }
        return
    }
    if ($origin -or $tunnel) { throw '上次试用只剩一个进程，请先执行 stop，再执行 start。' }
}
if ($Action -ne 'start') { Write-Output '没有运行中的试用隧道。'; return }

$node = (Get-Command node.exe).Source
$cloudflared = if (!$LocalOnly) { (Get-Command cloudflared.exe).Source }
$id = [Guid]::NewGuid().ToString('N')
$dir = Join-Path $stateDir $id
$null = New-Item -ItemType Directory -Path $dir -Force
$originProcess = $tunnelProcess = $null

Push-Location -LiteralPath $root
try {
    & $node 'node_modules/typescript/bin/tsc' --noEmit
    if ($LASTEXITCODE) { throw '试用版类型检查失败' }
    & $node 'node_modules/vite/bin/vite.js' build --mode trial --outDir (Join-Path $dir 'dist')
    if ($LASTEXITCODE) { throw '试用版构建失败' }

    $originLog = Join-Path $dir 'origin.log'
    $originProcess = Start-Process -FilePath $node -WorkingDirectory $dir -WindowStyle Hidden -PassThru `
        -ArgumentList @('"' + (Join-Path $root 'server\index.mjs') + '"', "--trial-id=$id") `
        -RedirectStandardOutput $originLog -RedirectStandardError (Join-Path $dir 'origin-error.log') `
        -Environment @{ PORT = '0'; ANIME_LOG_PUBLIC_TRIAL = '1'; ANIME_LOG_ENABLE_DUMP = '0' }
    $local = $null
    for ($i = 0; $i -lt 50 -and !$local -and !$originProcess.HasExited; $i++) {
        $local = [regex]::Match((' ' + (Get-Content -LiteralPath $originLog -Raw)), 'http://127\.0\.0\.1:\d+').Value
        if (!$local) { Start-Sleep -Milliseconds 200 }
    }
    if (!$local) { throw "试用服务未启动，请查看 $originLog" }
    if ((Invoke-WebRequest -Uri "$local/" -TimeoutSec 5).Content -notmatch '<div id="root">' -or
        (Invoke-WebRequest -Uri "$local/api/health" -TimeoutSec 5).StatusCode -ne 200 -or
        (Invoke-WebRequest -Uri "$local/unlock" -SkipHttpErrorCheck -TimeoutSec 5).StatusCode -ne 404 -or
        (Invoke-WebRequest -Uri "$local/api/sync/pull" -Method Post -SkipHttpErrorCheck -TimeoutSec 5).StatusCode -ne 404) {
        throw '本机试用访问检查失败，不发布隧道'
    }

    if ($LocalOnly) {
        $result = @{ id = $id; dir = $dir; url = $local; originPid = $originProcess.Id; localOnly = $true }
        $result | ConvertTo-Json | Set-Content -LiteralPath $statePath -Encoding utf8
        [pscustomobject]@{ URL = $local; Logs = $dir }
        return
    }

    $tunnelLog = Join-Path $dir 'cloudflared.log'
    $tunnelError = Join-Path $dir 'cloudflared-error.log'
    $tunnelProcess = Start-Process -FilePath $cloudflared -WorkingDirectory $dir -WindowStyle Hidden -PassThru `
        -ArgumentList @('tunnel', '--no-autoupdate', '--protocol', 'http2', '--url', $local, '--logfile', ('"' + $tunnelLog + '"')) `
        -RedirectStandardError $tunnelError
    $url = $null
    $ready = $false
    $lastError = ''
    for ($i = 0; $i -lt 60 -and !$tunnelProcess.HasExited; $i++) {
        if (!$url -and (Test-Path -LiteralPath $tunnelLog)) {
            $url = [regex]::Match((' ' + (Get-Content -LiteralPath $tunnelLog -Raw)), 'https://[a-z0-9-]+\.trycloudflare\.com').Value
        }
        if ($url) {
            try {
                $response = Invoke-WebRequest -Uri "$url/api/health" -SkipHttpErrorCheck -TimeoutSec 5 -MaximumRedirection 0
                if ($response.StatusCode -eq 200 -and ($response.Content | ConvertFrom-Json).ok) { $ready = $true; break }
                $lastError = "公网健康检查返回 $($response.StatusCode)"
            } catch { $lastError = $_.Exception.Message }
        }
        Start-Sleep -Seconds 1
    }
    if (!$ready) {
        $detail = Get-Content -LiteralPath $tunnelError -Tail 4
        throw "公网试用地址未就绪，请查看 $tunnelLog`n$lastError`n$detail"
    }

    $result = @{ id = $id; dir = $dir; url = $url; originPid = $originProcess.Id; tunnelPid = $tunnelProcess.Id }
    $result | ConvertTo-Json | Set-Content -LiteralPath $statePath -Encoding utf8
    [pscustomobject]@{ URL = $url; Logs = $dir }
} catch {
    foreach ($process in @($tunnelProcess, $originProcess)) {
        if ($process -and !$process.HasExited) { $process.Kill() }
    }
    throw
} finally {
    Pop-Location
}
