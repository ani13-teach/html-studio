param(
  [Parameter(Mandatory = $true)][int]$ServerProcessId,
  [long]$ServerStartTicks = 0,
  [Parameter(Mandatory = $true)][int]$Port
)

$ErrorActionPreference = 'Stop'
$mutex = $null
$context = $null
try {
  $process = Get-Process -Id $ServerProcessId -ErrorAction Stop
  $ticks = $process.StartTime.ToUniversalTime().Ticks
  if ($ServerStartTicks -and $ServerStartTicks -ne $ticks) { exit 0 }
  $server = Get-CimInstance Win32_Process -Filter "ProcessId = $ServerProcessId" -ErrorAction Stop
  $serverPath = Join-Path (Split-Path $PSScriptRoot -Parent) 'server.mjs'
  $pattern = '(?i)(?:^|\s)"?' + [regex]::Escape($serverPath) + '"?(?:\s|$)'
  if ($server.Name -ne 'node.exe' -or $server.CommandLine -notmatch $pattern) { throw '托盘无法关联此文件夹的后台服务。' }
  $created = $false
  $mutex = New-Object Threading.Mutex($true, "Local\HtmlStudioTray-$ServerProcessId-$ticks", [ref]$created)
  if (-not $created) { exit 0 }
  Add-Type -AssemblyName System.Windows.Forms, System.Drawing, System.Net.Http, System.Web.Extensions
  Add-Type -Path (Join-Path $PSScriptRoot 'studio-tray.cs') -ReferencedAssemblies System.Windows.Forms, System.Drawing, System.Net.Http, System.Web.Extensions
  [HtmlStudioTray]::ConfigureDisplay()
  $context = New-Object HtmlStudioTray($ServerProcessId, $ticks, $Port)
  [System.Windows.Forms.Application]::Run($context)
} catch {
  Add-Type -AssemblyName System.Windows.Forms
  [System.Windows.Forms.MessageBox]::Show($_.Exception.Message, 'HTML Studio', 'OK', 'Error') | Out-Null
  exit 1
} finally {
  if ($context) { $context.Dispose() }
  if ($mutex) { if ($created) { $mutex.ReleaseMutex() }; $mutex.Dispose() }
}
