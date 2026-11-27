import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createReadStream, existsSync } from 'node:fs';
import { cp, mkdir, mkdtemp, open, readFile, readdir, rename, rm, stat } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const pluginDir = resolve(fileURLToPath(new URL('../../../', import.meta.url)));
const parent = dirname(pluginDir);
const projectDir = basename(parent) === 'plugins' && existsSync(join(dirname(parent), 'package-lock.json'))
  ? dirname(parent) : undefined;
const dataDir = resolve(process.env.PAPER_READER_DATA ?? join(projectDir ?? homedir(), '.paper-reader'));
const port = Number(process.env.PAPER_READER_PORT ?? 47328);
const readJson = async (file) => JSON.parse(await readFile(file, 'utf8'));

async function health(origin) {
  let response;
  try {
    response = await fetch(origin + '/api/health', { signal: AbortSignal.timeout(1500) });
  } catch {
    return 'offline';
  }
  const body = await response.json().catch(() => null);
  return response.ok && body?.service === 'codex-paper-reader' ? 'ready' : 'occupied';
}

async function dependenciesReady(directory, dependencies) {
  const manifest = join(directory, 'node_modules', 'pdfjs-dist', 'package.json');
  try {
    if ((await readJson(manifest)).version !== dependencies['pdfjs-dist']) return false;
    const requireDependency = createRequire(manifest);
    requireDependency('@napi-rs/canvas');
    const markdown = await readJson(requireDependency.resolve('markdown-it/package.json'));
    return markdown.version === dependencies['markdown-it'];
  } catch {
    return false;
  }
}

async function installDependencies(cwd) {
  const args = ['ci', '--ignore-scripts', '--no-audit', '--no-fund', '--fetch-retries=1', '--fetch-timeout=30000'];
  const options = { cwd, stdio: ['ignore', 2, 2], windowsHide: true };
  const npm = process.platform === 'win32'
    ? spawn('npm ' + args.join(' '), { ...options, shell: true })
    : spawn('npm', args, options);
  const [code] = await once(npm, 'exit');
  if (code !== 0) throw new Error('安装阅读器依赖失败，请检查 npm 输出。');
}

async function readerDirectory() {
  const { version, dependencies } = await readJson(join(pluginDir, 'package.json'));
  if (await dependenciesReady(projectDir ?? pluginDir, dependencies)) return pluginDir;
  const runtimes = join(dataDir, 'runtime');
  const target = join(runtimes, version + '-' + process.platform + '-' + process.arch);
  if (await dependenciesReady(target, dependencies)) return target;
  await mkdir(runtimes, { recursive: true });
  const stage = await mkdtemp(join(runtimes, 'install-'));
  try {
    const files = (await readdir(pluginDir)).filter((name) =>
      name.endsWith('.mjs') || ['web', 'package.json', 'package-lock.json'].includes(name));
    await Promise.all(files.map((name) => cp(join(pluginDir, name), join(stage, name), { recursive: true })));
    await installDependencies(stage);
    if (!await dependenciesReady(stage, dependencies)) {
      throw new Error('当前系统缺少可用的阅读器依赖。');
    }
    try {
      await rename(stage, target);
    } catch (error) {
      if (!await dependenciesReady(target, dependencies)) throw error;
    }
    return target;
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

async function ensureReader(origin) {
  const state = await health(origin);
  if (state === 'ready') return;
  if (state === 'occupied') throw new Error('端口 ' + port + ' 已被其他服务占用，可用 PAPER_READER_PORT 指定其他端口。');
  const cwd = await readerDirectory();
  if (await health(origin) === 'ready') return;
  await mkdir(dataDir, { recursive: true });
  const logPath = join(dataDir, 'server.log');
  const log = await open(logPath, 'a');
  try {
    const server = spawn(process.execPath, [join(cwd, 'server.mjs')], {
      cwd, detached: true, windowsHide: true, stdio: ['ignore', log.fd, log.fd],
      env: { ...process.env, PAPER_READER_DATA: dataDir, PAPER_READER_PORT: String(port) },
    });
    await once(server, 'spawn');
    server.unref();
  } finally {
    await log.close();
  }
  for (let attempt = 0; attempt < 50; attempt++) {
    if (await health(origin) === 'ready') return;
    await delay(200);
  }
  throw new Error('阅读器启动失败。日志位于 ' + logPath);
}

async function inputPdf(args) {
  if (!args.length) return;
  if (args.length > 1 || extname(args[0]).toLowerCase() !== '.pdf') {
    throw new Error('请提供一份 PDF 的路径。');
  }
  const path = resolve(args[0]);
  const file = await stat(path).catch(() => null);
  if (!file?.isFile()) throw new Error('找不到这份 PDF。');
  if (file.size > 50 * 1024 * 1024) throw new Error('PDF 文件超过 50 MB。');
  return { path, name: basename(path), size: file.size };
}

async function importPdf(origin, file) {
  const response = await fetch(origin + '/api/papers', {
    method: 'POST',
    headers: {
      'content-type': 'application/pdf', 'content-length': String(file.size),
      'x-paper-name': encodeURIComponent(file.name),
    },
    body: createReadStream(file.path), duplex: 'half', signal: AbortSignal.timeout(120_000),
  });
  const paper = await response.json();
  if (!response.ok) throw new Error(paper.error ?? '导入 PDF 失败。');
  const { id, name, pages, ready, analysisStatus, folderId } = paper;
  const url = new URL(origin + '/');
  if (ready && analysisStatus !== 'generating') url.searchParams.set('paper', id);
  else if (folderId) url.searchParams.set('folder', folderId);
  return { url: url.href, paper: { id, name, pages, ready, analysisStatus, folderId } };
}

async function openDefaultBrowser(url) {
  const options = { windowsHide: true, stdio: ['ignore', 'ignore', 'inherit'] };
  const browser = process.platform === 'win32'
    ? spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      'Start-Process -FilePath $env:PAPER_READER_BROWSER_URL -ErrorAction Stop'], {
      ...options, env: { ...process.env, PAPER_READER_BROWSER_URL: url },
    })
    : spawn(process.platform === 'darwin' ? 'open' : 'xdg-open', [url], options);
  const [code] = await once(browser, 'exit');
  if (code !== 0) throw new Error('无法打开默认浏览器。请访问 ' + url);
}

try {
  const [major, minor] = process.versions.node.split('.').map(Number);
  if (major < 22 || (major === 22 && minor < 13)) throw new Error('阅读器需要 Node.js 22.13 或更新版本。');
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PAPER_READER_PORT 必须是有效的端口。');
  const args = process.argv.slice(2);
  const openBrowser = args[0] === '--browser';
  const file = await inputPdf(openBrowser ? args.slice(1) : args);
  const origin = 'http://127.0.0.1:' + port;
  await ensureReader(origin);
  const result = file ? await importPdf(origin, file) : { url: origin + '/' };
  console.log(JSON.stringify(result));
  if (openBrowser) await openDefaultBrowser(result.url);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
