# One-time setup (asks for one UAC prompt). ProxiFyre refuses to run when a normal user may write its config, so the manager gets a different way in:
#   1. Removes the earlier direct grants for your user (the write permission on app-config.json and the service start/stop entry), if present.
#   2. Installs C:\Program Files\IsaRobloxManager\proxifyre-apply.ps1 (a folder normal users cannot write) and a scheduled task "IRAM ProxiFyre Apply"
#      that runs it as SYSTEM, on demand only. Your user may start the task, nothing else.
#   3. Creates an admin-only result folder in ProgramData that the task writes its answer to.
#   4. Starts the ProxiFyre service.
# What the task does when the manager starts it: reads the staged config from the manager's data folder, refuses links and oversized files,
# validates every rule, swaps the config into place, restarts the service, and restores the old config if anything fails.
# Undo: schtasks /delete /tn "IRAM ProxiFyre Apply" /f ; delete C:\Program Files\IsaRobloxManager and C:\ProgramData\IsaRobloxManager.
param(
  [string]$User = "$env:USERDOMAIN\$env:USERNAME",
  [string]$Data = (Join-Path (Split-Path -Parent $PSScriptRoot) 'data'),
  [string]$Dir = (Join-Path $env:ProgramFiles 'ProxiFyre'),
  [switch]$Elevated
)
$ErrorActionPreference = 'Stop'
$admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $admin) {
  $argList = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "`"$PSCommandPath`"", '-User', "`"$User`"", '-Data', "`"$Data`"", '-Dir', "`"$Dir`"", '-Elevated')
  Start-Process powershell.exe -Verb RunAs -ArgumentList $argList -Wait
  exit
}
try {
  $svc = 'ProxiFyreService'; $taskName = 'IRAM ProxiFyre Apply'
  $cfg = Join-Path $Dir 'app-config.json'
  if (-not (Test-Path -LiteralPath $cfg)) { throw "Not found: $cfg. Install ProxiFyre and save one rule in its window first." }
  $sid = (New-Object Security.Principal.NTAccount($User)).Translate([Security.Principal.SecurityIdentifier]).Value
  Write-Host "User: $User ($sid)"
  $stage = Join-Path $Data 'proxifyre'
  New-Item -ItemType Directory -Force -Path $stage | Out-Null

  # 1. take back the earlier direct grants
  & icacls.exe $cfg /remove "*$sid" | Out-Host
  $sd = ((& sc.exe sdshow $svc) | Where-Object { $_.Trim() }) -join ''
  $ace = "(A;;LCRPWPLORC;;;$sid)"
  if ($sd.Contains($ace)) { & sc.exe sdset $svc $sd.Replace($ace, '') | Out-Host; Write-Host 'Removed the service start/stop entry for your user.' }

  # 2. helper script in a protected folder
  $app = Join-Path $env:ProgramFiles 'IsaRobloxManager'
  $out = Join-Path $env:ProgramData 'IsaRobloxManager\proxifyre'
  New-Item -ItemType Directory -Force -Path $app, $out | Out-Null
  & icacls.exe $app /inheritance:r /grant:r '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' '*S-1-5-32-545:(OI)(CI)RX' | Out-Null
  & icacls.exe (Split-Path -Parent $out) /inheritance:r /grant:r '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' '*S-1-5-32-545:(OI)(CI)RX' | Out-Null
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

  # 3. the task: SYSTEM, on demand, your user may start it
  $action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -ExecutionPolicy Bypass -File `"$script`""
  $principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
  $settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit (New-TimeSpan -Minutes 3) -MultipleInstances IgnoreNew -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
  Register-ScheduledTask -TaskName $taskName -Action $action -Principal $principal -Settings $settings -Force | Out-Null
  $ts = New-Object -ComObject Schedule.Service; $ts.Connect()
  $task = $ts.GetFolder('\').GetTask($taskName)
  $tsd = $task.GetSecurityDescriptor(4)
  if ($tsd -notmatch [regex]::Escape(";;;$sid)")) { $task.SetSecurityDescriptor($tsd + "(A;;GRGX;;;$sid)", 0) }
  Write-Host "Task '$taskName' installed; your user may start it."

  # 4. start the service (it was left stopped)
  $s = Get-Service -Name $svc
  if ($s.Status -ne 'Running') { Start-Service -Name $svc; (Get-Service -Name $svc).WaitForStatus('Running', '00:00:40') }
  Write-Host "ProxiFyre service: $((Get-Service -Name $svc).Status)"
  Write-Host ''
  Write-Host 'Done. The manager can now keep ProxiFyre in step with your account proxies.' -ForegroundColor Green
} catch {
  Write-Host "FAILED: $($_.Exception.Message)" -ForegroundColor Red
}
if ($Elevated) { Read-Host 'Press Enter to close' | Out-Null }
