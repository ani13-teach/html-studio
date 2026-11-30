$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot '..\launch.ps1')
$nodePath = (Get-Command node.exe).Source
$temp = Join-Path ([IO.Path]::GetTempPath()) ([Guid]::NewGuid().ToString())
$oldDataDir = $env:HTML_STUDIO_DATA_DIR
$oldNoTray = $env:HTML_STUDIO_NO_TRAY
$env:HTML_STUDIO_NO_TRAY = '1'
$env:HTML_STUDIO_DATA_DIR = $temp
$script:started = @()
$script:opened = @()
$script:failBrowser = $false
$script:sourceWriteTime = $null
$script:reportedBusy = $null
$script:reportedDegradationBusy = $null
$script:omitBusy = $false
$script:readSourceWriteTime = ${function:Get-StudioSourceWriteTime}
$script:readState = ${function:Get-StudioState}
function Get-StudioSourceWriteTime {
  if ($null -ne $script:sourceWriteTime) { return $script:sourceWriteTime }
  return & $script:readSourceWriteTime
}
function Get-StudioState([string]$Url) {
  $state = & $script:readState $Url
  if ($state -and $script:omitBusy) { $state.PSObject.Properties.Remove('busy') }
  if ($state -and $null -ne $script:reportedBusy) { $state.busy = $script:reportedBusy }
  if ($state -and $null -ne $script:reportedDegradationBusy) { $state.degradationBusy = $script:reportedDegradationBusy }
  return $state
}
function Start-Process {
  [CmdletBinding()]
  param([string]$FilePath, [string[]]$ArgumentList, [string]$WorkingDirectory, [string]$WindowStyle, [string]$RedirectStandardOutput, [string]$RedirectStandardError, [switch]$PassThru)
  if ($FilePath -like 'http://*') {
    if ($script:failBrowser) { throw 'Browser launch failed' }
    $script:opened += $FilePath
    return
  }
  $p = Microsoft.PowerShell.Management\Start-Process @PSBoundParameters
  $script:started += $p
  return $p
}
function Assert($Condition, [string]$Message) { if (-not $Condition) { throw $Message } }
function Get-FreePort {
  $socket = New-Object Net.Sockets.TcpListener([Net.IPAddress]::Loopback, 0)
  $socket.Start()
  $port = $socket.LocalEndpoint.Port
  $socket.Stop()
  return $port
}
try {
  $port = Get-FreePort
  Start-HtmlStudio -NodePath $nodePath -Port $port
  Assert (Test-StudioReady "http://127.0.0.1:$port") 'Cold start did not become ready'
  Assert ($script:opened.Count -eq 1) 'Cold start did not open the browser'
  Assert ($script:started.Count -eq 1) 'Cold start did not create exactly one server'
  Write-Output 'PASS: cold start waits for readiness and opens browser'
  Start-HtmlStudio -NodePath 'C:\missing-node.exe' -Port $port
  Assert ($script:opened.Count -eq 2) 'Repeated start did not reopen browser'
  Assert ($script:started.Count -eq 1) 'Repeated start created another server'
  Write-Output 'PASS: repeated start reuses server and reopens browser'
  $script:failBrowser = $true
  $caught = $false
  try { Start-HtmlStudio -NodePath $nodePath -Port $port } catch { $caught = $_.Exception.Message -eq 'Browser launch failed' }
  Assert $caught 'Browser errors were swallowed'
  $script:failBrowser = $false
  Write-Output 'PASS: browser failure is reported'
  $caught = $false
  try { Start-HtmlStudio -NodePath 'C:\missing-node.exe' -Port (Get-FreePort) } catch { $caught = $_.Exception.Message -like '*Node.js*' }
  Assert $caught 'Missing Node.js was not reported'
  Write-Output 'PASS: missing Node.js is reported'
  $busy = New-Object Net.Sockets.TcpListener([Net.IPAddress]::Loopback, 0)
  $busy.Start()
  try {
    $caught = $false
    try { Start-HtmlStudio -NodePath $nodePath -Port $busy.LocalEndpoint.Port } catch { $caught = $_.Exception.Message -like '*startup-error.log*' }
    Assert $caught 'Occupied port was not reported'
    Assert ($script:opened.Count -eq 2) 'Browser opened before service readiness'
    Write-Output 'PASS: occupied port is reported without opening browser'
  } finally { $busy.Stop() }
  $script:omitBusy = $true
  Assert-StudioIdle "http://127.0.0.1:$port"
  $script:omitBusy = $false
  Write-Output 'PASS: legacy idle probe rejects empty prompt without saving'
  $oldProcess = $script:started[0]
  $script:sourceWriteTime = [DateTime]::UtcNow
  $script:reportedBusy = $true
  $startedBefore = $script:started.Count
  $openedBefore = $script:opened.Count
  Start-HtmlStudio -NodePath 'C:\missing-node.exe' -Port $port
  Assert ($script:opened.Count -eq ($openedBefore + 1)) 'Active generation blocked reopening the page'
  Assert (-not $oldProcess.HasExited) 'Busy server was terminated'
  Assert ($script:started.Count -eq $startedBefore) 'Busy server was replaced'
  $script:reportedBusy = $null
  Write-Output 'PASS: active generation reopens browser without restarting server'
  $script:reportedDegradationBusy = $true
  $openedBefore = $script:opened.Count
  Start-HtmlStudio -NodePath 'C:\missing-node.exe' -Port $port
  Assert ($script:opened.Count -eq ($openedBefore + 1)) 'Background detection blocked reopening the page'
  Assert (-not $oldProcess.HasExited) 'Active degradation server was terminated'
  Assert ($script:started.Count -eq $startedBefore) 'Active degradation server was replaced'
  $script:reportedDegradationBusy = $null
  Write-Output 'PASS: active background detection reopens browser without restarting server'
  $before = Get-StudioState "http://127.0.0.1:$port"
  Start-HtmlStudio -NodePath $nodePath -Port $port
  Assert $oldProcess.HasExited 'Outdated server did not exit'
  Assert ($script:started.Count -eq ($startedBefore + 1)) 'Outdated server was not replaced once'
  $after = Get-StudioState "http://127.0.0.1:$port"
  Assert ($before.token -ne $after.token) 'Restart did not load a fresh server'
  Assert ($before.history.Count -eq $after.history.Count) 'Restart changed history'
  $script:sourceWriteTime = $null
  Write-Output 'PASS: changed source replaces stale server and preserves history'
  $startedBefore = $script:started.Count
  Start-HtmlStudio -NodePath $nodePath -Port $port
  Assert ($script:started.Count -eq $startedBefore) 'Current server was restarted unnecessarily'
  Write-Output 'PASS: current server is reused after update'
} finally {
  foreach ($p in $script:started) { if (-not $p.HasExited) { Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue; $p.WaitForExit() } }
  $env:HTML_STUDIO_DATA_DIR = $oldDataDir
  $env:HTML_STUDIO_NO_TRAY = $oldNoTray
  Remove-Item -LiteralPath $temp -Recurse -Force -ErrorAction SilentlyContinue
}
