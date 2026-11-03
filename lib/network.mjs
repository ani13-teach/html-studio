import http from 'node:http';
import https from 'node:https';
import tls from 'node:tls';
import { isIP } from 'node:net';
import { Readable } from 'node:stream';
import { createGunzip, createInflate, createBrotliDecompress } from 'node:zlib';
import { execFile } from 'node:child_process';

export const DEFAULT_NETWORK = Object.freeze({ mode: 'system', url: '' });
export class NetworkError extends Error { constructor(message) { super(message); this.name = 'NetworkError'; } }
export function proxyAddress(value) {
  let url;
  try { url = new URL(value); } catch { throw new NetworkError('请填写完整的 HTTP 或 HTTPS 代理地址。'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || !url.hostname || url.search || url.hash || url.pathname !== '/') throw new NetworkError('代理地址只支持 HTTP 或 HTTPS，不包含账号、密码、路径或查询参数。');
  return url.origin;
}
export function normalizeNetwork(input = DEFAULT_NETWORK) {
  if (!input || typeof input !== 'object' || !['direct', 'system', 'manual'].includes(input.mode)) throw new NetworkError('请选择有效的代理模式。');
  const url = typeof input.url === 'string' ? input.url.trim() : '';
  return { mode: input.mode, url: url ? proxyAddress(url) : input.mode === 'manual' ? proxyAddress('') : '' };
}
export function readWindowsProxy(signal) {
  if (process.platform !== 'win32') return Promise.reject(new NetworkError('无法读取 Windows 系统代理，请选择直连或手动填写代理。'));
  const script = "[Console]::OutputEncoding=[Text.Encoding]::UTF8; $ErrorActionPreference='Stop'; Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings' | Select-Object ProxyEnable,ProxyServer,ProxyOverride,AutoConfigURL | ConvertTo-Json -Compress";
  return new Promise((resolve, reject) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', windowsHide: true, timeout: 10000, signal }, (e, stdout) => {
      if (e) return reject(new NetworkError(signal?.aborted ? '请求已停止或超时。' : '无法读取 Windows 系统代理，请改用手动填写代理。'));
      try { resolve(JSON.parse(stdout.replace(/^\uFEFF/, '').trim())); } catch { reject(new NetworkError('Windows 系统代理返回的数据无法读取。')); }
    });
  });
}
export function systemProxyFor(system, protocol = 'https:') {
  if (!system?.ProxyEnable) {
    if (system?.AutoConfigURL) throw new NetworkError('系统正在使用自动代理脚本，请改为手动填写 HTTP 代理地址。');
    return null;
  }
  const value = String(system.ProxyServer || '').trim();
  if (!value) throw new NetworkError('系统代理已开启，但没有代理地址。');
  let address = value;
  if (value.includes('=') || value.includes(';')) {
    const map = new Map(value.split(';').filter(Boolean).map(entry => { const i = entry.indexOf('='); return i < 0 ? ['', entry.trim()] : [entry.slice(0, i).trim().toLowerCase(), entry.slice(i + 1).trim()]; }));
    address = map.get(protocol.slice(0, -1)) || map.get('') || '';
    if (!address) {
      if (!map.has('http') && !map.has('https')) throw new NetworkError('系统未配置 HTTP 或 HTTPS 代理，请手动填写代理地址。');
      return null;
    }
  }
  return proxyAddress(address.includes('://') ? address : 'http://' + address);
}
function loopback(host) { return host === 'localhost' || host.endsWith('.localhost') || host === '::1' || host === '0.0.0.0' || (isIP(host) === 4 && host.startsWith('127.')); }
export function matchesBypass(target, pattern) {
  const host = target.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (pattern.toLowerCase() === '<local>') return !host.includes('.') && !host.includes(':');
  const escaped = pattern.toLowerCase().replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
  const re = new RegExp('^' + escaped + '$', 'i');
  const port = target.port || (target.protocol === 'https:' ? '443' : '80');
  return re.test(host) || re.test(host + ':' + port) || re.test(target.origin);
}
export function resolveProxy(targetUrl, settings, system) {
  const target = new URL(targetUrl), network = normalizeNetwork(settings);
  const host = target.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (loopback(host) || network.mode === 'direct') return null;
  if (network.mode === 'manual') return network.url;
  const proxy = systemProxyFor(system, target.protocol);
  if (String(system?.ProxyOverride || '').split(';').some(p => p.trim() && matchesBypass(target, p.trim()))) return null;
  return proxy;
}
export async function systemProxyStatus(read = readWindowsProxy) {
  try {
    const system = await read();
    return { http: systemProxyFor(system, 'http:'), https: systemProxyFor(system, 'https:'), error: null };
  } catch (e) { return { http: null, https: null, error: e.message }; }
}
function tunnel(proxyUrl, target, signal) {
  return new Promise((resolve, reject) => {
    const proxy = new URL(proxyUrl), secure = target.protocol === 'https:';
    const authority = target.hostname + ':' + (target.port || (secure ? '443' : '80'));
    const client = proxy.protocol === 'https:' ? https : http;
    let socket, settled = false;
    const proxyHostname = proxy.hostname.replace(/^\[|\]$/g, '');
    const req = client.request(proxy, { method: 'CONNECT', path: authority, headers: { Host: authority }, agent: false, ...(proxy.protocol === 'https:' ? { servername: isIP(proxyHostname) ? '' : proxyHostname } : {}) });
    const timer = setTimeout(() => fail(new NetworkError('连接代理或供应商超时。')), 20000);
    function cleanup() { clearTimeout(timer); signal?.removeEventListener('abort', abort); }
    function fail(e) { if (settled) return; settled = true; cleanup(); req.destroy(); socket?.destroy(); reject(e); }
    function abort() { fail(new NetworkError('请求已停止或超时。')); }
    function finish(connection) { if (settled) { connection.destroy(); return; } settled = true; cleanup(); resolve(connection); }
    req.on('error', () => fail(new NetworkError('无法连接代理，请检查代理地址及 FlClash 是否运行。')));
    req.on('connect', (res, connected, head) => {
      socket = connected;
      if (settled) return connected.destroy();
      if (res.statusCode !== 200) return fail(new NetworkError('代理拒绝建立连接（HTTP ' + res.statusCode + '）。'));
      if (head.length) connected.unshift(head);
      connected.once('error', () => fail(new NetworkError('代理连接中断。')));
      if (!secure) return finish(connected);
      const hostname = target.hostname.replace(/^\[|\]$/g, '');
      socket = tls.connect({ socket: connected, servername: isIP(hostname) ? undefined : hostname, ALPNProtocols: ['http/1.1'] });
      socket.once('error', () => fail(new NetworkError('通过代理建立供应商 HTTPS 连接失败。')));
      socket.once('secureConnect', () => finish(socket));
    });
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort(); else req.end();
  });
}
function nativeFetch(targetUrl, init, proxy) {
  const target = new URL(targetUrl);
  if (!['http:', 'https:'].includes(target.protocol)) return Promise.reject(new NetworkError('供应商地址只支持 HTTP 或 HTTPS。'));
  const client = target.protocol === 'https:' ? https : http;
  const agent = new client.Agent({ keepAlive: false, proxyEnv: {} });
  // Each request owns its connection, so changing proxy settings cannot reuse an old route.
  if (proxy) agent.createConnection = (_options, callback) => { tunnel(proxy, target, init.signal).then(socket => callback(null, socket), callback); };
  return new Promise((resolve, reject) => {
    const headers = Object.fromEntries(new Headers(init.headers));
    headers['accept-encoding'] = 'gzip, deflate, br';
    if (init.body !== undefined && init.body !== null) headers['content-length'] = Buffer.byteLength(init.body);
    const req = client.request(target, { method: init.method || 'GET', headers, agent, signal: init.signal }, res => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode)) { res.destroy(); agent.destroy(); return reject(new NetworkError('供应商返回了重定向，请填写最终接口地址。')); }
      const responseHeaders = new Headers();
      for (let i = 0; i < res.rawHeaders.length; i += 2) responseHeaders.append(res.rawHeaders[i], res.rawHeaders[i + 1]);
      let stream = res;
      const noBody = init.method === 'HEAD' || [204, 205, 304].includes(res.statusCode);
      const decompress = { gzip: createGunzip, deflate: createInflate, br: createBrotliDecompress }[res.headers['content-encoding']];
      if (decompress && !noBody) {
        stream = decompress(); res.on('error', e => stream.destroy(e)); stream.on('close', () => res.destroy()); res.pipe(stream);
        responseHeaders.delete('content-encoding'); responseHeaders.delete('content-length');
      }
      res.once('close', () => agent.destroy());
      if (noBody) res.resume();
      try { resolve(new Response(noBody ? null : Readable.toWeb(stream), { status: res.statusCode, statusText: res.statusMessage, headers: responseHeaders })); }
      catch (e) { res.destroy(); agent.destroy(); reject(e); }
    });
    req.on('error', e => { agent.destroy(); reject(e instanceof NetworkError ? e : new NetworkError(init.signal?.aborted ? '请求已停止或超时。' : proxy ? '通过代理连接供应商失败。' : '无法直连供应商，请检查地址或代理设置。')); });
    req.on('upgrade', (_res, socket) => { socket.destroy(); agent.destroy(); reject(new NetworkError('供应商返回了不支持的连接升级。')); });
    req.end(init.body);
  });
}
export function createProviderFetch(getSettings, read = readWindowsProxy) {
  return async (url, init = {}) => {
    init.signal?.throwIfAborted();
    const network = normalizeNetwork(getSettings());
    const target = new URL(url), host = target.hostname.replace(/^\[|\]$/g, '').toLowerCase();
    const system = network.mode === 'system' && !loopback(host) ? await read(init.signal) : null;
    init.signal?.throwIfAborted();
    return nativeFetch(url, init, resolveProxy(url, network, system));
  };
}
