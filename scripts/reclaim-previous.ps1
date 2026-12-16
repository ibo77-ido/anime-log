# Pre-launch sweep: terminate leftover background processes from the previous run
# of this app, so that every launch is a clean restart.
#
# Only three kinds of processes are targeted (never other apps):
#   PORT    - node.exe / cloudflared.exe listening on -Port
#   SCRIPT  - node.exe running launch-all.mjs or tunnel-run.mjs
#   TUNNEL  - cloudflared.exe whose args point at 127.0.0.1:<Port>
# plus every descendant of the above. PIDs in -Keep (the current launcher and
# its ancestors) are never touched. ASCII-only on purpose: Windows PowerShell
# 5.1 reads BOM-less scripts as ANSI.
param(
  [int]$Port = 5273,
  [string]$Keep = ''
)

$ErrorActionPreference = 'SilentlyContinue'

$procs = @(Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId, Name, CommandLine)
$byPid = @{}
foreach ($p in $procs) { $byPid[[int]$p.ProcessId] = $p }

$keepSet = @{}
foreach ($raw in ($Keep -split ',')) {
  $n = 0
  if ([int]::TryParse($raw.Trim(), [ref]$n)) {
    $cur = $n
    while ($cur -and $byPid.ContainsKey($cur) -and -not $keepSet.ContainsKey($cur)) {
      $keepSet[$cur] = $true
      $cur = [int]$byPid[$cur].ParentProcessId
    }
  }
}

$targets = @{}
function Add-Target([int]$id, [string]$code) {
  if ($id -le 0) { return }
  if ($keepSet.ContainsKey($id)) { return }
  if (-not $byPid.ContainsKey($id)) { return }
  if ($targets.ContainsKey($id)) { return }
  $targets[$id] = $code
}

# 1) whoever is listening on the app port
$owners = @(Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue |
  ForEach-Object { [int]$_.OwningProcess } | Sort-Object -Unique)
foreach ($o in $owners) {
  if ($byPid.ContainsKey($o)) {
    $name = [string]$byPid[$o].Name
    if ($name -ieq 'node.exe' -or $name -ieq 'cloudflared.exe') { Add-Target $o 'PORT' }
  }
}

# 2) this app's launcher / tunnel display script, and its quick tunnel
foreach ($p in $procs) {
  $name = [string]$p.Name
  $cmd = [string]$p.CommandLine
  if (-not $cmd) { continue }
  $id = [int]$p.ProcessId
  if ($name -ieq 'node.exe' -and $cmd -match '(anime-log[\\/]scripts[\\/]|scripts[\\/])(launch-all|tunnel-run)\.mjs') {
    Add-Target $id 'SCRIPT'
  }
  if ($name -ieq 'cloudflared.exe' -and $cmd -match ('127\.0\.0\.1[:/]' + $Port + '(\D|$)')) {
    Add-Target $id 'TUNNEL'
  }
}

# 3) descendants of anything above (e.g. cloudflared spawned by the server)
do {
  $changed = $false
  foreach ($p in $procs) {
    $id = [int]$p.ProcessId
    if ($targets.ContainsKey($id) -or $keepSet.ContainsKey($id)) { continue }
    if ($targets.ContainsKey([int]$p.ParentProcessId)) {
      $targets[$id] = 'CHILD'
      $changed = $true
    }
  }
} while ($changed)

# 4) stop them
foreach ($id in @($targets.Keys)) {
  $p = $byPid[$id]
  Stop-Process -Id $id -Force -ErrorAction SilentlyContinue
  Write-Output ('KILLED|' + $id + '|' + [string]$p.Name + '|' + [string]$targets[$id])
}
if ($targets.Count -eq 0) { Write-Output 'NONE' }
