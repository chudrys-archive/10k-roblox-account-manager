# Helper task body. Runs as SYSTEM from C:\Program Files\IsaRobloxManager (a folder normal users cannot write), started by the manager through the
# scheduled task "IRAM ProxiFyre Apply". tools\proxifyre-access.ps1 puts a header in front of this file that defines:
#   $Stage (folder the manager stages pending.json + request.json in), $Out (admin-only result folder), $Cfg (ProxiFyre app-config.json),
#   $Backup (copy of the previous config), $Svc (service name)
# It treats everything in $Stage as untrusted data: it refuses links, size-limits, parses and validates the JSON, and only then swaps the config.
$ErrorActionPreference = 'Stop'
$reqId = ''
$swapped = $false
function Finish([bool]$ok, [string]$msg) {
  $o = [ordered]@{ id = $reqId; ok = $ok; message = $msg; at = (Get-Date).ToString('o') } | ConvertTo-Json -Compress
  [IO.File]::WriteAllText((Join-Path $Out 'result.json'), $o, (New-Object Text.UTF8Encoding $false))
  exit 0
}
function PlainFile([string]$p, [bool]$dir) {
  if (-not (Test-Path -LiteralPath $p -PathType $(if ($dir) { 'Container' } else { 'Leaf' }))) { throw "missing: $p" }
  $i = Get-Item -LiteralPath $p -Force
  if ($i.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "refusing a link: $p" }
  if (-not $dir -and $i.Length -gt 200KB) { throw "too large: $p" }
}
function Check($cfg) {
  if ($null -eq $cfg.proxies) { throw 'the config has no proxies list' }
  foreach ($p in @($cfg.proxies)) {
    if (-not ($p.socks5ProxyEndpoint -is [string]) -or $p.socks5ProxyEndpoint -notmatch '^(\[[0-9A-Fa-f:.]+\]|[A-Za-z0-9.-]+):\d{1,5}$') { throw 'a rule has a bad proxy endpoint' }
    $names = @($p.appNames)
    if ($names.Count -lt 1) { throw 'a rule has no program' }
    foreach ($n in $names) { if (-not ($n -is [string]) -or $n -match '[\x00-\x1f]') { throw 'a rule has a bad program name' } }
    foreach ($x in @($p.supportedProtocols)) { if ($x -notin 'TCP', 'UDP') { throw 'a rule has a bad protocol' } }
    foreach ($x in @($p.supportedAddressFamilies)) { if ($x -notin 'IPv4', 'IPv6') { throw 'a rule has a bad address family' } }
    if ($p.socks5Transport -and $p.socks5Transport -notin 'TCP', 'TLS') { throw 'a rule has a bad transport' }
  }
}
function ServiceUp([bool]$restart, [bool]$start) {
  $s = Get-Service -Name $Svc
  if ($restart -and $s.Status -ne 'Stopped') { Stop-Service -Name $Svc -Force; (Get-Service -Name $Svc).WaitForStatus('Stopped', '00:00:30') }
  if (($restart -or $start) -and (Get-Service -Name $Svc).Status -ne 'Running') { Start-Service -Name $Svc; (Get-Service -Name $Svc).WaitForStatus('Running', '00:00:40') }
}
try {
  PlainFile $Stage $true
  $reqFile = Join-Path $Stage 'request.json'; $cfgFile = Join-Path $Stage 'pending.json'
  PlainFile $reqFile $false; PlainFile $cfgFile $false
  $req = [IO.File]::ReadAllText($reqFile, [Text.Encoding]::UTF8) | ConvertFrom-Json
  if ([string]$req.id -notmatch '^[A-Za-z0-9-]{1,64}$') { throw 'bad request id' }
  $reqId = [string]$req.id
  $raw = [IO.File]::ReadAllText($cfgFile, [Text.Encoding]::UTF8).TrimStart([char]0xFEFF)
  Check ($raw | ConvertFrom-Json)
  $old = [IO.File]::ReadAllText($Cfg, [Text.Encoding]::UTF8)
  [IO.File]::WriteAllText($Backup, $old, (New-Object Text.UTF8Encoding $false))
  if ($raw -ne $old) { [IO.File]::WriteAllText($Cfg, $raw, (New-Object Text.UTF8Encoding $false)); $swapped = $true }
  ServiceUp ([bool]$req.restart) ([bool]$req.start)
  Finish $true 'applied'
} catch {
  $why = $_.Exception.Message
  if ($swapped) {
    try { [IO.File]::WriteAllText($Cfg, $old, (New-Object Text.UTF8Encoding $false)); $why += ' (the previous config was restored)' } catch { $why += ' (restoring the previous config failed)' }
    try { Start-Service -Name $Svc -ErrorAction Stop } catch { $why += '; the service could not be started again' }
  }
  Finish $false $why
}
