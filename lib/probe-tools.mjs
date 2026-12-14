// 探针工具管理：把 lmfpd(dubias) 和 ccfp(ccfingerprint) 安装到数据目录，调用并解析结果。
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import {
  toolSpecs, resolveModelMatch, buildFingerprintArgs, buildIdentityArgs, buildDowngradeArgs, CCFP_KEY_ENV,
  summarizeFingerprint, summarizeIdentity, summarizeDowngrade
} from './probe.mjs';

const TOOL_BINS = { lmfpd: ['node_modules', 'lmfpd', 'bin', 'fpd.js'], ccfp: ['node_modules', 'ccfingerprint', 'bin', 'ccfp.js'] };
const PACKAGE_DIRS = { lmfpd: ['node_modules', 'lmfpd'], ccfp: ['node_modules', 'ccfingerprint'] };

function abortError() { const e = new Error('检测已停止。'); e.name = 'AbortError'; return e; }

function runProcess(argv, { env, signal, timeoutMs = 300000, maxStdout = 16 * 1024 * 1024, maxStderr = 1024 * 1024 } = {}) {
  return new Promise((resolve, reject) => {
    let child;
    try { child = spawn(argv[0], argv.slice(1), { env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }); }
    catch (e) { reject(new Error('无法启动检测工具：' + e.message)); return; }
    let stdout = '', stderr = '', settled = false, timer = null;
    const finish = (fn, value) => { if (settled) return; settled = true; clearTimeout(timer); signal?.removeEventListener('abort', onAbort); fn(value); };
    const onAbort = () => { try { child.kill(); } catch {} finish(reject, abortError()); };
    timer = setTimeout(() => { try { child.kill(); } catch {} finish(reject, new Error('检测工具运行超时。')); }, timeoutMs);
    if (signal) { if (signal.aborted) return onAbort(); signal.addEventListener('abort', onAbort, { once: true }); }
    child.stdout.on('data', chunk => { if (stdout.length < maxStdout) stdout += chunk.toString('utf8'); });
    child.stderr.on('data', chunk => { if (stderr.length < maxStderr) stderr += chunk.toString('utf8'); });
    child.on('error', e => finish(reject, new Error('无法启动检测工具：' + e.message)));
    child.on('close', code => finish(resolve, { code: code ?? -1, stdout, stderr }));
  });
}

function parseJsonOutput(text, label) {
  const trimmed = String(text || '').trim();
  if (!trimmed) throw new Error(label + '没有返回数据。');
  try { return JSON.parse(trimmed); } catch {}
  const start = trimmed.indexOf('{'), end = trimmed.lastIndexOf('}');
  if (start >= 0 && end > start) {
    try { return JSON.parse(trimmed.slice(start, end + 1)); } catch {}
  }
  throw new Error(label + '返回的数据无法解析。');
}

export function createProbeTools({ dataDir, listProviderModels, getProxy }) {
  const toolsDir = path.join(dataDir, 'probe-tools');
  const runsDir = path.join(dataDir, 'probe-runs');
  let installing = null;
  let identityData = null;
  let bankData = null;
  const lookupCache = new Map();

  const cliPath = kind => path.join(toolsDir, ...TOOL_BINS[kind]);
  const pkgPath = kind => path.join(toolsDir, ...PACKAGE_DIRS[kind], 'package.json');

  function clearCaches() {
    identityData = null; bankData = null; lookupCache.clear();
  }

  function npmCli() {
    const candidates = [
      path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js'),
      path.join(path.dirname(process.execPath), '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js')
    ];
    return candidates.find(existsSync) || null;
  }

  async function installSpecs(specs, { signal } = {}) {
    const npm = npmCli();
    if (!npm) throw new Error('找不到 npm，无法下载探针工具。');
    await fs.mkdir(toolsDir, { recursive: true });
    const argv = [process.execPath, npm, 'install', '--prefix', toolsDir, '--no-save', '--no-audit', '--no-fund', '--loglevel=error', '--fetch-retries=2', ...specs];
    const env = { ...process.env, npm_config_update_notifier: 'false' };
    const result = await runProcess(argv, { env, signal, timeoutMs: 600000 });
    if (result.code !== 0) {
      const detail = (result.stderr || result.stdout || ('退出码 ' + result.code)).trim();
      throw new Error('安装探针工具失败：' + detail.slice(-400));
    }
  }

  async function ensure(signal) {
    if (existsSync(cliPath('lmfpd')) && existsSync(cliPath('ccfp'))) return info();
    if (!installing) {
      installing = (async () => {
        const specs = toolSpecs();
        try { await installSpecs([specs.lmfpd, specs.ccfp], { signal }); }
        catch (e) {
          if (signal?.aborted) throw e;
          if (specs.ccfpFallback && specs.ccfpFallback !== specs.ccfp) await installSpecs([specs.lmfpd, specs.ccfpFallback], { signal });
          else throw e;
        }
        clearCaches();
        return info();
      })().finally(() => { installing = null; });
    }
    return installing;
  }

  async function update(signal) {
    clearCaches();
    await fs.rm(path.join(toolsDir, 'node_modules'), { recursive: true, force: true });
    await fs.rm(path.join(toolsDir, 'package-lock.json'), { force: true });
    return ensure(signal);
  }

  async function info() {
    const result = { installed: existsSync(cliPath('lmfpd')) && existsSync(cliPath('ccfp')), toolsDir, lmfpd: null, ccfp: null };
    try {
      const pkg = JSON.parse(await fs.readFile(pkgPath('lmfpd'), 'utf8'));
      const bank = JSON.parse(await fs.readFile(path.join(toolsDir, 'node_modules', 'lmfpd', 'data', 'unified_bank.json'), 'utf8'));
      result.lmfpd = { version: pkg.version || null, bankModels: Array.isArray(bank.models) ? bank.models.length : null, bankBuiltAt: bank.built_at || null };
    } catch {}
    try {
      const pkg = JSON.parse(await fs.readFile(pkgPath('ccfp'), 'utf8'));
      const datasetPath = path.join(toolsDir, 'node_modules', 'ccfingerprint', 'src', 'dataset.json');
      let dataset = null;
      try { dataset = JSON.parse(await fs.readFile(datasetPath, 'utf8')); } catch {}
      result.ccfp = {
        version: pkg.version || null,
        dataset: dataset?.version || null,
        datasetUpdated: dataset?.updated || null,
        identities: Array.isArray(dataset?.identities) ? dataset.identities.length : null,
        models: Array.isArray(dataset?.identities) ? new Set(dataset.identities.map(item => item.label).filter(Boolean)).size : null
      };
    } catch {}
    return result;
  }

  async function loadIdentityDataset() {
    if (identityData) return identityData;
    const datasetPath = path.join(toolsDir, 'node_modules', 'ccfingerprint', 'src', 'dataset.json');
    identityData = JSON.parse(await fs.readFile(datasetPath, 'utf8'));
    return identityData;
  }

  async function bankModels() {
    if (!bankData) {
      bankData = (async () => {
        try {
          const file = path.join(toolsDir, 'node_modules', 'lmfpd', 'data', 'unified_bank.json');
          const bank = JSON.parse(await fs.readFile(file, 'utf8'));
          return (bank.models || []).map(item => ({ id: item.id, display_name: item.display_name || item.id }));
        } catch { return []; }
      })();
    }
    return bankData;
  }

  async function runCliJson(kind, args, { env, signal, timeoutMs = 420000 } = {}) {
    const result = await runProcess([process.execPath, cliPath(kind), ...args], { env, signal, timeoutMs });
    if (result.code !== 0) {
      const detail = (result.stderr || result.stdout || ('退出码 ' + result.code)).trim();
      throw new Error((kind === 'ccfp' ? 'ccfingerprint' : 'dubias') + ' 执行失败：' + detail.slice(-400));
    }
    return result.stdout;
  }

  async function lookupIdentity(id) {
    const key = String(id || '');
    if (!key) return { known: false, id: key };
    if (lookupCache.has(key)) return lookupCache.get(key);
    const promise = (async () => {
      const dataset = await loadIdentityDataset();
      const identity = (dataset.identities || []).find(item => { try { return new RegExp(item.pattern, 'i').test(key); } catch { return false; } });
      if (!identity) return { known: false, id: key };
      const stdout = await runCliJson('ccfp', ['models', key, '--json'], { env: { ...process.env, NODE_NO_WARNINGS: '1' }, timeoutMs: 60000 });
      return parseJsonOutput(stdout, '模型身份表');
    })().catch(() => ({ known: false, id: key }));
    lookupCache.set(key, promise);
    return promise;
  }

  function buildEnv(key, kind, proxyUrl) {
    const env = { ...process.env };
    for (const name of ['API_KEY', 'BASE_URL', 'MODEL', 'CCFP_API_KEY', 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'GEMINI_API_KEY', 'GOOGLE_API_KEY']) delete env[name];
    env.NODE_NO_WARNINGS = '1';
    if (key) {
      if (kind === 'lmfpd') env.API_KEY = key;
      else env[CCFP_KEY_ENV] = key;
    }
    if (proxyUrl) {
      env.HTTP_PROXY = env.HTTPS_PROXY = env.http_proxy = env.https_proxy = proxyUrl;
      env.NO_PROXY = env.no_proxy = '127.0.0.1,localhost,::1';
      env.NODE_USE_ENV_PROXY = '1';
    }
    return env;
  }

  async function resolveModel({ provider, key, manualModel = '', signal } = {}) {
    await ensure(signal);
    let providerModels = [];
    if (typeof listProviderModels === 'function' && key) {
      try {
        const listSignal = signal ? AbortSignal.any([signal, AbortSignal.timeout(15000)]) : AbortSignal.timeout(15000);
        const list = await listProviderModels(provider, key, listSignal);
        if (Array.isArray(list)) providerModels = list;
      } catch {}
    }
    const bank = await bankModels();
    const lookup = id => lookupIdentity(id);
    return resolveModelMatch({ rawModel: provider.model, manualModel, lookupIdentity: lookup, providerModels, bankModels: bank });
  }

  async function runStep({ step, provider, key, target, reportDir, options = {}, signal }) {
    await ensure(signal);
    await fs.mkdir(reportDir, { recursive: true });
    const safeId = String(provider.id || 'provider').replace(/[^a-zA-Z0-9_-]/g, '_');
    const proxyUrl = typeof getProxy === 'function' ? await getProxy(target.baseUrl).catch(() => null) : null;
    if (step === 'fingerprint') {
      const args = buildFingerprintArgs({ target, model: provider.model, tokenizer: options.tokenizer !== false });
      const env = buildEnv(key, 'lmfpd', proxyUrl);
      const stdout = await runCliJson('lmfpd', args, { env, signal, timeoutMs: 360000 });
      const raw = parseJsonOutput(stdout, '随机数指纹');
      const artifact = path.join(reportDir, safeId + '-fingerprint.json');
      await fs.writeFile(artifact, stdout, 'utf8');
      return { summary: summarizeFingerprint(raw), artifacts: [artifact] };
    }
    const env = buildEnv(key, 'ccfp', proxyUrl);
    const isIdentity = step === 'identity';
    const reportPath = path.join(reportDir, safeId + (isIdentity ? '-identity-report.json' : '-downgrade-report.json'));
    const outputPath = path.join(reportDir, safeId + (isIdentity ? '-identity.md' : '-downgrade.md'));
    const verdictPath = path.join(reportDir, safeId + (isIdentity ? '-identity-verdict.json' : '-downgrade-verdict.json'));
    const args = isIdentity
      ? buildIdentityArgs({ target, model: provider.model, reportPath, outputPath })
      : buildDowngradeArgs({ target, model: provider.model, reportPath, outputPath, level: options.iqLevel || 'standard' });
    const stdout = await runCliJson('ccfp', args, { env, signal, timeoutMs: 480000 });
    const verdict = parseJsonOutput(stdout, isIdentity ? '身份与能力探针' : '降智检测');
    await fs.writeFile(verdictPath, JSON.stringify(verdict, null, 2), 'utf8');
    return {
      summary: isIdentity ? summarizeIdentity(verdict) : summarizeDowngrade(verdict),
      artifacts: [reportPath, outputPath, verdictPath].filter(file => existsSync(file))
    };
  }

  return { info, ensure, update, resolveModel, runStep, runsDir, toolsDir };
}
