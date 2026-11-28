# One-time setup for per-account proxies, started from the manager (Details -> Proxy -> Set up). Asks for one UAC prompt.
# ProxiFyre refuses to run when a normal user may write its config, so the manager gets a different way in. This script:
#   1. Installs ProxiFyre 2.7.0 (x64) if it is missing: the official MSI from github.com/wiresock/proxifyre, checked against a pinned SHA-256.
#   2. Creates a starter app-config.json if there is none (ProxiFyre needs one rule to start; the starter rule matches a program that never runs).
#   3. Takes back any earlier direct write grant for your user on that config and on the service.
#   4. Installs src\proxifyre-apply.ps1 into C:\Program Files\IsaRobloxManager (a folder normal users cannot write) and a scheduled task
#      "IRAM ProxiFyre Apply" that runs it as SYSTEM, on demand only. Your user may start the task, nothing else.
#   5. Creates an admin-only result folder in ProgramData that the task writes its answer to, and starts the ProxiFyre service.
# What the task does when the manager starts it: reads the staged config from the manager's data folder, refuses links and oversized files,
# validates every rule, swaps the config into place, restarts the service, and restores the old config if anything fails.
# The answer of this script is written to <data>\proxifyre\setup-result.json.
# Undo: schtasks /delete /tn "IRAM ProxiFyre Apply" /f ; delete C:\Program Files\IsaRobloxManager and C:\ProgramData\IsaRobloxManager.
param(
  [string]$User = "$env:USERDOMAIN\$env:USERNAME",
  [string]$Data = (Join-Path (Split-Path -Parent $PSScriptRoot) 'data'),
  [string]$Dir = (Join-Path $env:ProgramFiles 'ProxiFyre'),
  [switch]$Elevated,
  [switch]$Quiet
)
$ErrorActionPreference = 'Stop'
$stage = Join-Path $Data 'proxifyre'
function Report([bool]$ok, [string]$msg) {
  try {
    New-Item -ItemType Directory -Force -Path $stage | Out-Null
    $o = [ordered]@{ ok = $ok; message = $msg; at = (Get-Date).ToString('o') } | ConvertTo-Json -Compress
    [IO.File]::WriteAllText((Join-Path $stage 'setup-result.json'), $o, (New-Object Text.UTF8Encoding $false))
  } catch { }
}
$admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $admin) {
  $argList = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "`"$PSCommandPath`"", '-User', "`"$User`"", '-Data', "`"$Data`"", '-Dir', "`"$Dir`"", '-Elevated')
  if ($Quiet) { $argList += '-Quiet' }
  try {
    $p = Start-Process powershell.exe -Verb RunAs -ArgumentList $argList -Wait -PassThru
    exit $p.ExitCode
  } catch {
    Report $false 'The Windows prompt was cancelled or could not be shown.'
    exit 2
  }
}
$code = 0
try {
  $svc = 'ProxiFyreService'; $taskName = 'IRAM ProxiFyre Apply'
  $cfg = Join-Path $Dir 'app-config.json'
  $sid = (New-Object Security.Principal.NTAccount($User)).Translate([Security.Principal.SecurityIdentifier]).Value
  Write-Host "User: $User ($sid)"
  New-Item -ItemType Directory -Force -Path $stage | Out-Null

  $app = Join-Path $env:ProgramFiles 'IsaRobloxManager'
  $out = Join-Path $env:ProgramData 'IsaRobloxManager\proxifyre'
  New-Item -ItemType Directory -Force -Path $app, $out | Out-Null
  & icacls.exe $app /inheritance:r /grant:r '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' '*S-1-5-32-545:(OI)(CI)RX' | Out-Null
  & icacls.exe (Split-Path -Parent $out) /inheritance:r /grant:r '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' '*S-1-5-32-545:(OI)(CI)RX' | Out-Null

  # 1. ProxiFyre itself
  if (-not (Test-Path -LiteralPath (Join-Path $Dir 'ProxiFyre.exe'))) {
    if ($env:PROCESSOR_ARCHITECTURE -ne 'AMD64') { throw 'Automatic install supports 64-bit Intel/AMD Windows only. Install ProxiFyre by hand from github.com/wiresock/proxifyre and run Set up again.' }
    $msiUrl = 'https://github.com/wiresock/proxifyre/releases/download/v2.7.0/ProxiFyre-2.7.0-win-x64.msi'
    $msiSha = '8238B1A14EAB067BEE1223440117B9245A8DBD052D59666F5A6AF499AEAD76AC'
    $msi = Join-Path $app 'ProxiFyre-2.7.0-win-x64.msi'
    Write-Host 'Downloading ProxiFyre 2.7.0 ...'
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
    Invoke-WebRequest -Uri $msiUrl -OutFile $msi -UseBasicParsing
    if ((Get-FileHash -LiteralPath $msi -Algorithm SHA256).Hash -ne $msiSha) { Remove-Item -LiteralPath $msi -Force; throw 'The downloaded ProxiFyre installer does not match the expected checksum, so it was not run.' }
    Write-Host 'Installing ProxiFyre ...'
    $mi = Start-Process msiexec.exe -ArgumentList @('/i', "`"$msi`"", '/qn', '/norestart') -Wait -PassThru
    if ($mi.ExitCode -ne 0 -and $mi.ExitCode -ne 3010) { throw "The ProxiFyre installer failed (exit code $($mi.ExitCode))." }
    if (-not (Test-Path -LiteralPath (Join-Path $Dir 'ProxiFyre.exe'))) { throw "ProxiFyre.exe was not found in $Dir after installing." }
  }

  # 2. starter config
  if (-not (Test-Path -LiteralPath $cfg)) {
    $starter = @'
{
  "logLevel": "Error",
  "bypassLan": false,
  "proxies": [
    {
      "id": "iram-placeholder",
      "appNames": ["C:\\ProgramData\\IsaRobloxManager\\placeholder\\never-runs.exe"],
      "socks5ProxyEndpoint": "127.0.0.1:9",
      "socks5Transport": "TCP",
      "supportedProtocols": ["TCP"],
      "supportedAddressFamilies": ["IPv4"]
    }
  ],
  "excludes": []
}
'@
    [IO.File]::WriteAllText($cfg, $starter, (New-Object Text.UTF8Encoding $false))
    Write-Host 'Created a starter ProxiFyre config.'
  }

  # 3. take back earlier direct grants
  & icacls.exe $cfg /remove "*$sid" | Out-Null
  $sd = ((& sc.exe sdshow $svc) | Where-Object { $_.Trim() }) -join ''
  $ace = "(A;;LCRPWPLORC;;;$sid)"
  if ($sd.Contains($ace)) { & sc.exe sdset $svc $sd.Replace($ace, '') | Out-Null; Write-Host 'Removed the earlier service start/stop entry for your user.' }

  # 4. helper script in the protected folder, and the task
  $header = @(
    "`$Stage = '$($stage.Replace("'", "''"))'",
    "`$Out = '$($out.Replace("'", "''"))'",
    "`$Cfg = '$($cfg.Replace("'", "''"))'",
    "`$Backup = '$((Join-Path $app 'app-config.previous.json').Replace("'", "''"))'",
    "`$Svc = '$svc'",
    ''
  ) -join "`r`n"
  $body = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'proxifyre-apply.ps1'))
  $script = Join-Path $app 'proxifyre-apply.ps1'
  [IO.File]::WriteAllText($script, $header + $body, (New-Object Text.UTF8Encoding $true))
  $action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -ExecutionPolicy Bypass -File `"$script`""
  $principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
  $settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit (New-TimeSpan -Minutes 3) -MultipleInstances IgnoreNew -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
  Register-ScheduledTask -TaskName $taskName -Action $action -Principal $principal -Settings $settings -Force | Out-Null
  $ts = New-Object -ComObject Schedule.Service; $ts.Connect()
  $task = $ts.GetFolder('\').GetTask($taskName)
  $tsd = $task.GetSecurityDescriptor(4)
  if ($tsd -notmatch [regex]::Escape(";;;$sid)")) { $task.SetSecurityDescriptor($tsd + "(A;;GRGX;;;$sid)", 0) }
  Write-Host "Task '$taskName' installed; your user may start it."

  # 5. service
  $s = Get-Service -Name $svc
  if ($s.Status -ne 'Running') { Start-Service -Name $svc; (Get-Service -Name $svc).WaitForStatus('Running', '00:00:40') }
  Write-Host "ProxiFyre service: $((Get-Service -Name $svc).Status)"
  Report $true 'ready'
  Write-Host ''
  Write-Host 'Done. The manager can now keep ProxiFyre in step with your account proxies.' -ForegroundColor Green
} catch {
  $code = 1
  Report $false $_.Exception.Message
  Write-Host "FAILED: $($_.Exception.Message)" -ForegroundColor Red
}
if ($Elevated -and -not $Quiet) { Read-Host 'Press Enter to close' | Out-Null }
exit $code
