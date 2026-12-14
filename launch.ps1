param(
  [string]$NodePath,
  [int]$Port = $(if ($env:PORT) { [int]$env:PORT } else { 3210 })
)

$ErrorActionPreference = 'Stop'
$StudioRoot = $PSScriptRoot

function Get-StudioState([string]$Url) {
  try {
    $state = Invoke-RestMethod -Uri "$Url/api/state" -TimeoutSec 2 -UseBasicParsing
    if ($state.appId -eq 'html-studio' -and $state.token -and $state.outputDir -and $null -ne $state.providers) { return $state }
  } catch {}
  return $null
}

function Test-StudioReady([string]$Url) { return $null -ne (Get-StudioState $Url) }

function Get-StudioServerProcess([int]$Port) {
  $listener = Get-NetTCPConnection -LocalAddress '127.0.0.1' -LocalPort $Port -State Listen -ErrorAction Stop | Select-Object -First 1
  $process = Get-CimInstance Win32_Process -Filter "ProcessId = $($listener.OwningProcess)" -ErrorAction Stop
  $serverPath = Join-Path $StudioRoot 'server.mjs'
  $pattern = '(?i)(?:^|\s)"?' + [regex]::Escape($serverPath) + '"?(?:\s|$)'
  if ($process.Name -ne 'node.exe' -or $process.CommandLine -notmatch $pattern) {
    throw '当前端口运行的不是此文件夹中的 HTML Studio，请先关闭另一个程序。'
  }
  return $process
}

function Get-StudioSourceWriteTime {
  $files = @((Get-Item -LiteralPath (Join-Path $StudioRoot 'server.mjs')))
  $files += @(Get-ChildItem -LiteralPath (Join-Path $StudioRoot 'lib') -Filter '*.mjs' -File)
  $files += @(Get-ChildItem -LiteralPath (Join-Path $StudioRoot 'public') -File)
  return ($files | Sort-Object LastWriteTimeUtc -Descending | Select-Object -First 1).LastWriteTimeUtc
}

function Assert-StudioIdle([string]$Url) {
  $state = Get-StudioState $Url
  if (-not $state) { throw '无法确认程序是否正在生成，请稍后重试启动。' }
  if ($state.PSObject.Properties.Name -contains 'busy') {
    if ($state.busy -or $state.auditBusy -or $state.degradationBusy -or $state.probeBusy) { throw '当前任务正在运行，请等待完成或点击停止后，再重新启动以加载更新。' }
    return
  }
  # Empty prompts are rejected before calling any supplier, including in older versions.
  $body = @{ providerId = $state.selectedProviderId; prompt = '' } | ConvertTo-Json -Compress
  try {
    $null = Invoke-WebRequest -Uri "$Url/api/generate" -Method Post -Headers @{ 'X-Local-Token' = $state.token } -ContentType 'application/json' -Body $body -TimeoutSec 3 -UseBasicParsing
  } catch {
    $status = if ($_.Exception.Response) { [int]$_.Exception.Response.StatusCode } else { 0 }
    if ($status -eq 400) { return }
    if ($status -eq 409) { throw '正在生成作品，请等待完成或点击停止后，再重新启动以加载更新。' }
    throw '无法确认程序是否正在生成，请稍后重试启动。'
  }
  throw '无法确认程序是否正在生成，请稍后重试启动。'
}

function Start-StudioTray([int]$Port) {
  if ($env:HTML_STUDIO_NO_TRAY -eq '1') { return }
  $server = Get-StudioServerProcess $Port
  $process = Get-Process -Id $server.ProcessId -ErrorAction Stop
  $trayPath = Join-Path $StudioRoot 'lib\studio-tray.ps1'
  $arguments = '-NoProfile -NonInteractive -STA -ExecutionPolicy Bypass -File "' + $trayPath + '" -ServerProcessId ' + $process.Id + ' -ServerStartTicks ' + $process.StartTime.ToUniversalTime().Ticks + ' -Port ' + $Port
  Start-Process -FilePath 'powershell.exe' -ArgumentList $arguments -WorkingDirectory $StudioRoot -WindowStyle Hidden | Out-Null
}

function Start-HtmlStudio([string]$NodePath, [int]$Port = 3210) {
  if ($Port -lt 1 -or $Port -gt 65535) { throw '端口必须在 1 到 65535 之间。' }
  $url = "http://127.0.0.1:$Port"
  $state = Get-StudioState $url
  $existing = $null
  $outdated = $false
  if ($state) {
    $existing = Get-StudioServerProcess $Port
    $outdated = (Get-StudioSourceWriteTime) -gt $existing.CreationDate.ToUniversalTime()
    if ($outdated) {
      # Keep running tasks on their current server; opening the page never requires a restart.
      try { Assert-StudioIdle $url } catch { $outdated = $false }
    }
  }
  if (-not $state -or $outdated) {
    if (-not $NodePath -and $existing) { $NodePath = $existing.ExecutablePath }
    if (-not $NodePath) {
      $node = Get-Command node.exe -ErrorAction SilentlyContinue
      if ($node) { $NodePath = $node.Source }
    }
    if (-not $NodePath) {
      $paths = [Environment]::GetEnvironmentVariable('Path', 'User') + ';' + [Environment]::GetEnvironmentVariable('Path', 'Machine')
      foreach ($entry in ($paths -split ';')) {
        if (-not $entry) { continue }
        $candidate = Join-Path ([Environment]::ExpandEnvironmentVariables($entry.Trim('"'))) 'node.exe'
        if (Test-Path -LiteralPath $candidate -PathType Leaf) { $NodePath = $candidate; break }
      }
    }
    if (-not $NodePath -or -not (Test-Path -LiteralPath $NodePath -PathType Leaf)) { throw '找不到 Node.js，请先安装 Node.js 22 或更高版本，再重新启动。' }
    if ($outdated) {
      try { Assert-StudioIdle $url } catch {
        Start-Process -FilePath $url -ErrorAction Stop
        Start-StudioTray -Port $Port
        return
      }
      $current = Get-StudioServerProcess $Port
      if ($current.ProcessId -ne $existing.ProcessId) { throw '运行中的程序已发生变化，请重新启动。' }
      $oldProcess = Get-Process -Id $existing.ProcessId -ErrorAction Stop
      Stop-Process -Id $oldProcess.Id -ErrorAction Stop
      if (-not $oldProcess.WaitForExit(10000)) { throw '旧程序未能退出，请稍后重试。' }
    }
    $logDir = if ($env:HTML_STUDIO_DATA_DIR) { $env:HTML_STUDIO_DATA_DIR } else { Join-Path $StudioRoot 'data' }
    New-Item -ItemType Directory -Path $logDir -Force | Out-Null
    $stdout = Join-Path $logDir 'startup.log'
    $stderr = Join-Path $logDir 'startup-error.log'
    $previousPort = $env:PORT
    try {
      $env:PORT = [string]$Port
      $process = Start-Process -FilePath $NodePath -ArgumentList ('"' + (Join-Path $StudioRoot 'server.mjs') + '"') -WorkingDirectory $StudioRoot -WindowStyle Hidden -RedirectStandardOutput $stdout -RedirectStandardError $stderr -PassThru
    } finally { $env:PORT = $previousPort }
    $deadline = (Get-Date).AddSeconds(20)
    while (-not (Test-StudioReady $url)) {
      if ($process.HasExited) {
        $detail = Get-Content -LiteralPath $stderr -Raw -Encoding UTF8 -ErrorAction SilentlyContinue
        throw "HTML Studio 启动失败。`n$detail`n启动记录：$stderr"
      }
      if ((Get-Date) -ge $deadline) { throw "HTML Studio 启动超时，无法访问 $url。`n启动记录：$stderr" }
      Start-Sleep -Milliseconds 200
    }
  }
  Start-Process -FilePath $url -ErrorAction Stop
  Start-StudioTray -Port $Port
}

if ($MyInvocation.InvocationName -ne '.') {
  try { Start-HtmlStudio -NodePath $NodePath -Port $Port }
  catch {
    Add-Type -AssemblyName System.Windows.Forms
    [System.Windows.Forms.MessageBox]::Show($_.Exception.Message, 'HTML Studio', 'OK', 'Error') | Out-Null
    exit 1
  }
}
