$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$node = (Get-Command node.exe).Source
$temp = Join-Path ([IO.Path]::GetTempPath()) ('studio-tray-' + [Guid]::NewGuid())
$oldData = $env:HTML_STUDIO_DATA_DIR
$oldNoTray = $env:HTML_STUDIO_NO_TRAY
$processes = @()
$context = $null
New-Item -ItemType Directory -Path $temp -Force | Out-Null
Add-Type -AssemblyName System.Windows.Forms, System.Drawing, System.Net.Http, System.Web.Extensions
Add-Type -Path (Join-Path $root 'lib\studio-tray.cs') -ReferencedAssemblies System.Windows.Forms, System.Drawing, System.Net.Http, System.Web.Extensions
[HtmlStudioTray]::ConfigureDisplay()
function Assert($condition, [string]$message) { if (-not $condition) { throw $message } }
function Get-FreePort {
  $socket = New-Object Net.Sockets.TcpListener([Net.IPAddress]::Loopback, 0)
  $socket.Start(); $port = $socket.LocalEndpoint.Port; $socket.Stop(); return $port
}
function Wait-Task($task) {
  $deadline = (Get-Date).AddSeconds(20)
  while (-not $task.IsCompleted) {
    [System.Windows.Forms.Application]::DoEvents()
    if ((Get-Date) -gt $deadline) { throw 'Tray action timed out' }
    Start-Sleep -Milliseconds 20
  }
  $null = $task.GetAwaiter().GetResult()
}
function Wait-State([string]$url) {
  for ($i = 0; $i -lt 100; $i++) {
    try { return Invoke-RestMethod "$url/api/state" -TimeoutSec 1 -UseBasicParsing } catch { Start-Sleep -Milliseconds 100 }
  }
  throw 'Server did not start'
}
function Post([string]$route, $value) {
  Invoke-RestMethod -Uri "$script:url$route" -Method Post -Headers @{ 'X-Local-Token' = $script:state.token } -ContentType 'application/json; charset=utf-8' -Body ([Text.Encoding]::UTF8.GetBytes(($value | ConvertTo-Json -Depth 8 -Compress))) -UseBasicParsing -TimeoutSec 10
}
try {
  $env:HTML_STUDIO_DATA_DIR = $temp
  $env:HTML_STUDIO_NO_TRAY = '1'
  $port = Get-FreePort
  $script:url = "http://127.0.0.1:$port"
  $oldPort = $env:PORT
  try {
    $env:PORT = [string]$port
    $server = Start-Process -FilePath $node -ArgumentList ('"' + (Join-Path $root 'server.mjs') + '"') -WindowStyle Hidden -PassThru
  } finally { $env:PORT = $oldPort }
  $processes += $server
  $script:state = Wait-State $url
  $saved = Post '/api/provider' @{ name = 'Tray test'; type = 'openai'; baseUrl = 'http://127.0.0.1:1'; model = 'test'; apiKey = 'tray-test-key' }
  $null = Post '/api/settings' @{ degradationBackgroundEnabled = $true }
  $null = Post '/api/degradation-plan' @{ providerIds = @($saved.provider.id); questionId = 'coin-blind-touch-ja'; mode = 'analysis'; rounds = 3; intervalMs = 1000; maxTokens = 256; startAt = [DateTime]::UtcNow.AddHours(1).ToString('o') }
  $context = New-Object HtmlStudioTray($server.Id, ($server.StartTime.ToUniversalTime().Ticks + 1), $port)
  Wait-Task ($context.RefreshAsync())
  Assert (-not $context.TrayIcon.Visible) 'Tray attached to a different process instance'
  Assert (-not $server.HasExited) 'Process identity mismatch stopped a live server'
  $context.Dispose()
  Write-Output 'PASS: process identity mismatch removes tray without touching server'
  $context = New-Object HtmlStudioTray($server.Id, $server.StartTime.ToUniversalTime().Ticks, $port)
  Wait-Task ($context.RefreshAsync())
  Assert $context.TrayIcon.Visible 'Tray icon is hidden'
  Assert ($context.TrayIcon.Text -like '*0 / 3*') 'Tray does not display actual background progress'
  $menu = $context.TrayIcon.ContextMenuStrip
  Assert ($menu.Items[2].Text -eq '打开网页') 'Open action is missing'
  Assert ($menu.Items[3].Text -eq '退出后台服务') 'Exit action is missing'
  Assert (-not $menu.Items[0].Enabled) 'Status item must not be actionable'
  $shots = Join-Path $root '.test-output'
  New-Item -ItemType Directory -Path $shots -Force | Out-Null
  $context.TrayIcon.Icon.ToBitmap().Save((Join-Path $shots 'tray-icon.png'), [Drawing.Imaging.ImageFormat]::Png)
  $bounds = [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea
  $menu.Show((New-Object Drawing.Point(($bounds.Right - 320), ($bounds.Bottom - 170))))
  [System.Windows.Forms.Application]::DoEvents()
  Start-Sleep -Milliseconds 300
  $bitmap = New-Object Drawing.Bitmap(($menu.Width + 24), ($menu.Height + 24))
  $graphics = [Drawing.Graphics]::FromImage($bitmap)
  try {
    $graphics.CopyFromScreen(($menu.Left - 12), ($menu.Top - 12), 0, 0, $bitmap.Size)
    $bitmap.Save((Join-Path $shots 'tray-menu.png'), [Drawing.Imaging.ImageFormat]::Png)
  } finally { $graphics.Dispose(); $bitmap.Dispose(); $menu.Close() }
  Write-Output 'PASS: native tray icon, current progress and menu render correctly'
  # Exercise the real menu event rather than calling the stop method directly.
  $menu.Items[3].PerformClick()
  $deadline = (Get-Date).AddSeconds(15)
  while (-not $server.HasExited -or $context.TrayIcon.Visible) {
    [System.Windows.Forms.Application]::DoEvents()
    if ((Get-Date) -gt $deadline) { throw 'Exit menu did not stop the server process' }
    Start-Sleep -Milliseconds 30
  }
  [System.Windows.Forms.Application]::DoEvents()
  Assert (-not $context.TrayIcon.Visible) 'Exit did not remove the tray icon'
  Write-Output 'PASS: exit menu stops scheduled detection, closes server and removes icon'
  $context.Dispose(); $context = $null

  # The CLI starts its own tray; attaching again must not create a second icon.
  $env:HTML_STUDIO_NO_TRAY = $null
  $port = Get-FreePort
  $script:url = "http://127.0.0.1:$port"
  try {
    $env:PORT = [string]$port
    $server = Start-Process -FilePath $node -ArgumentList ('"' + (Join-Path $root 'server.mjs') + '"') -WindowStyle Hidden -PassThru
  } finally { $env:PORT = $oldPort }
  $processes += $server
  $script:state = Wait-State $url
  $tray = $null
  for ($i = 0; $i -lt 80; $i++) {
    $trayInfo = Get-CimInstance Win32_Process -Filter "ParentProcessId = $($server.Id) AND Name = 'powershell.exe'" | Where-Object { $_.CommandLine -like '*studio-tray.ps1*' } | Select-Object -First 1
    if ($trayInfo) { $tray = Get-Process -Id $trayInfo.ProcessId; break }
    Start-Sleep -Milliseconds 100
  }
  Assert ($null -ne $tray) 'CLI did not start tray process'
  $processes += $tray
  Start-Sleep -Seconds 3
  Assert (-not $tray.HasExited) 'Tray process exited unexpectedly'
  $arguments = '-NoProfile -NonInteractive -STA -ExecutionPolicy Bypass -File "' + (Join-Path $root 'lib\studio-tray.ps1') + '" -ServerProcessId ' + $server.Id + ' -ServerStartTicks ' + $server.StartTime.ToUniversalTime().Ticks + ' -Port ' + $port
  $duplicate = Start-Process powershell.exe -ArgumentList $arguments -WindowStyle Hidden -PassThru
  $processes += $duplicate
  Assert ($duplicate.WaitForExit(10000)) 'Duplicate tray did not exit'
  Assert ($duplicate.ExitCode -eq 0) 'Duplicate tray failed instead of reusing existing icon'
  Assert (-not $tray.HasExited) 'Existing tray was terminated by duplicate start'
  Write-Output 'PASS: CLI starts tray automatically and repeated attachment keeps one tray'
  $null = Post '/api/service/stop' @{}
  Assert ($server.WaitForExit(10000)) 'Server did not stop'
  Assert ($tray.WaitForExit(10000)) 'Tray remained after server exited'
  Write-Output 'PASS: server exit automatically removes its tray process'

  $port = Get-FreePort
  $script:url = "http://127.0.0.1:$port"
  try {
    $env:PORT = [string]$port
    $legacy = Start-Process -FilePath $node -ArgumentList ('"' + (Join-Path $root 'tests\fixtures\legacy-tray-service.mjs') + '"') -WindowStyle Hidden -PassThru
  } finally { $env:PORT = $oldPort }
  $processes += $legacy
  $script:state = Wait-State $url
  $context = New-Object HtmlStudioTray($legacy.Id, $legacy.StartTime.ToUniversalTime().Ticks, $port)
  Wait-Task ($context.RefreshAsync())
  Assert ($context.TrayIcon.Text -like '*1 / 3*') 'Legacy service state was not displayed'
  $context.TrayIcon.ContextMenuStrip.Items[3].PerformClick()
  $deadline = (Get-Date).AddSeconds(15)
  while (-not $legacy.HasExited -or $context.TrayIcon.Visible) {
    [System.Windows.Forms.Application]::DoEvents()
    if ((Get-Date) -gt $deadline) { throw 'Legacy exit did not finish' }
    Start-Sleep -Milliseconds 30
  }
  Assert (Test-Path (Join-Path $temp 'legacy-stopped')) 'Legacy process was killed before stopping detection'
  Write-Output 'PASS: legacy service stops detection before closing its process'
} finally {
  if ($context) { $context.Dispose() }
  foreach ($process in $processes) { if (-not $process.HasExited) { Stop-Process -Id $process.Id -Force -ErrorAction SilentlyContinue; $process.WaitForExit() } }
  $env:HTML_STUDIO_DATA_DIR = $oldData
  $env:HTML_STUDIO_NO_TRAY = $oldNoTray
  Remove-Item -LiteralPath $temp -Recurse -Force -ErrorAction SilentlyContinue
}
