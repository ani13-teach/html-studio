import { spawn } from 'node:child_process';

function protect(value, decrypt = false, signal) {
  signal?.throwIfAborted();
  if (process.platform !== 'win32') throw new Error('密钥保护需要 Windows。');
  const script = `$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.Security;
  $value=[Console]::In.ReadToEnd();
  $scope=[System.Security.Cryptography.DataProtectionScope]::CurrentUser;
  ${decrypt
    ? '[Console]::Out.Write([Text.Encoding]::UTF8.GetString([Security.Cryptography.ProtectedData]::Unprotect([Convert]::FromBase64String($value),$null,$scope)))'
    : '[Console]::Out.Write([Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect([Text.Encoding]::UTF8.GetBytes($value),$null,$scope)))'}`;
  return new Promise((resolve, reject) => {
    const proc = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, signal });
    let out = '';
    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', chunk => out += chunk);
    proc.stderr.resume();
    proc.stdin.on('error', () => {});
    proc.on('error', () => reject(new Error('无法启动 Windows 密钥保护。')));
    proc.on('close', code => code === 0 ? resolve(out.trim()) : reject(new Error('本机密钥保护失败，请用保存配置时的 Windows 账户运行。')));
    proc.stdin.end(value);
  });
}
export const seal = value => protect(value);
export const unseal = (value, signal) => protect(value, true, signal);
