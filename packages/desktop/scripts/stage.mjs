/**
 * 打安装包前的准备：在 build/ 下摆好交给 electron-builder 的东西。node_modules 用 npm 在干净目录里重装一份，
 * 绕开 pnpm 的软链（electron-builder 认不全）。
 *
 *   build/app/        app 本体（进 asar）：package.json、dist/（主进程、预加载、助手子进程）、
 *                     renderer/（界面）、node_modules/（运行时依赖）
 *   build/resources/  随包资源（extraResources）：pi-config/（助手配置目录 packages/agent/.pi：提示词、设置、skill）、
 *                     bin/rg（助手的 grep 工具用）
 *   build/cache/      下载缓存（ripgrep、原生包），重跑不重下
 *
 *   node scripts/stage.mjs mac|win    默认当前平台
 *
 * 先跑过仓库根的 vite build（界面）和本包的 scripts/build.mjs（主进程），dist:mac / dist:win 会按顺序跑。
 * Mac 出 universal 包：原生包 x64 / arm64 两套都装，rg 用 lipo 合成一个。
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repo = path.resolve(desktop, '../..');
const buildDir = path.join(desktop, 'build');
const appDir = path.join(buildDir, 'app');
const resDir = path.join(buildDir, 'resources');
const cacheDir = path.join(buildDir, 'cache');

const TARGETS = {
  mac: { os: 'darwin', archs: ['x64', 'arm64'] },
  win: { os: 'win32', archs: ['x64'] },
};
const targetName = process.argv[2] ?? (process.platform === 'win32' ? 'win' : 'mac');
const target = TARGETS[targetName];
if (!target) throw new Error(`不认识的平台：${targetName}（mac / win）`);

/** 运行时外部依赖（主进程、助手子进程打包时 external 的那些）+ 更新器；版本跟开发环境装的一致 */
const RUNTIME_DEPS = [
  ['@napi-rs/keyring', 'packages/desktop'],
  ['@node-rs/jieba', 'packages/desktop'],
  ['electron-updater', 'packages/desktop'],
  ['@earendil-works/pi-coding-agent', 'packages/agent'],
  ['@earendil-works/pi-ai', 'packages/agent'],
];
/** 带平台二进制的包：每个目标架构的那份都要在 node_modules 里 */
const NATIVE_DEPS = ['@napi-rs/keyring', '@node-rs/jieba'];

const RIPGREP_VERSION = '14.1.1';
/** sha256 取自 ripgrep 发布页各文件的 .sha256 */
const RIPGREP = {
  'darwin-arm64': {
    file: `ripgrep-${RIPGREP_VERSION}-aarch64-apple-darwin.tar.gz`,
    sha256: '24ad76777745fbff131c8fbc466742b011f925bfa4fffa2ded6def23b5b937be',
  },
  'darwin-x64': {
    file: `ripgrep-${RIPGREP_VERSION}-x86_64-apple-darwin.tar.gz`,
    sha256: 'fc87e78f7cb3fea12d69072e7ef3b21509754717b746368fd40d88963630e2b3',
  },
  'win32-x64': {
    file: `ripgrep-${RIPGREP_VERSION}-x86_64-pc-windows-msvc.zip`,
    sha256: 'd0f534024c42afd6cb4d38907c25cd2b249b79bbe6cc1dbee8e3e37c2b6e25a1',
  },
};

const isWin = process.platform === 'win32';

function run(cmd, args, cwd) {
  console.log(`[stage] ${cmd} ${args.join(' ')}`);
  // Windows 上 npm 是 npm.cmd，要经 shell 起
  execFileSync(cmd, args, { cwd, stdio: 'inherit', shell: isWin && cmd === 'npm' });
}

/** 从某个包目录往上找 node_modules/<name>/package.json（Pi 的 exports 不让 resolve 到 package.json） */
function installedPackage(name, fromDir) {
  let dir = path.join(repo, fromDir);
  for (;;) {
    const file = path.join(dir, 'node_modules', name, 'package.json');
    if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8'));
    const parent = path.dirname(dir);
    if (parent === dir) throw new Error(`找不到 ${name}（从 ${fromDir} 往上找），先在仓库根 pnpm install`);
    dir = parent;
  }
}

function sha256(file) {
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function copyFresh(from, to) {
  if (!fs.existsSync(from)) throw new Error(`缺少 ${path.relative(repo, from)}`);
  fs.cpSync(from, to, { recursive: true });
}

function stageApp() {
  const desktopPkg = JSON.parse(fs.readFileSync(path.join(desktop, 'package.json'), 'utf8'));

  // 主进程、预加载、知识库服务进程、助手子进程（不带 sourcemap）
  fs.mkdirSync(path.join(appDir, 'dist'), { recursive: true });
  for (const file of ['main.cjs', 'preload.cjs', 'service.cjs', 'agent-host.mjs']) {
    copyFresh(path.join(desktop, 'dist', file), path.join(appDir, 'dist', file));
  }
  // 界面：仓库根 vite 产物
  if (!fs.existsSync(path.join(repo, 'dist', 'index.html'))) throw new Error('缺少界面产物 dist/index.html，先跑 vite build');
  copyFresh(path.join(repo, 'dist'), path.join(appDir, 'renderer'));

  const dependencies = {};
  for (const [name, from] of RUNTIME_DEPS) dependencies[name] = installedPackage(name, from).version;
  const pkg = {
    name: 'readingwiki',
    productName: 'ReadingWiki',
    version: desktopPkg.version,
    description: '深读 ReadingWiki',
    author: 'ReadingWiki',
    private: true,
    main: 'dist/main.cjs',
    dependencies,
  };
  fs.writeFileSync(path.join(appDir, 'package.json'), `${JSON.stringify(pkg, null, 2)}\n`);
  // 不跑依赖的安装脚本（原生模块都是预编译包，和开发环境 pnpm 的默认一致）
  run('npm', ['install', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund'], appDir);

  // npm 只装本机架构的原生包；目标的其它架构从 npm 拉 tarball 补进去
  for (const name of NATIVE_DEPS) {
    const main = JSON.parse(fs.readFileSync(path.join(appDir, 'node_modules', name, 'package.json'), 'utf8'));
    for (const arch of target.archs) {
      const prefix = `${name}-${target.os}-${arch}`;
      const platformPkg = Object.keys(main.optionalDependencies ?? {}).find(p => p === prefix || p === `${prefix}-msvc`);
      if (!platformPkg) throw new Error(`${name} 没有 ${target.os}-${arch} 的预编译包`);
      const dest = path.join(appDir, 'node_modules', platformPkg);
      if (fs.existsSync(path.join(dest, 'package.json'))) continue;
      addTarball(platformPkg, main.optionalDependencies[platformPkg], dest);
    }
  }
}

function addTarball(name, version, dest) {
  const dir = path.join(cacheDir, 'npm');
  fs.mkdirSync(dir, { recursive: true });
  const tgz = path.join(dir, `${name.replace('@', '').replace('/', '-')}-${version}.tgz`);
  if (!fs.existsSync(tgz)) run('npm', ['pack', `${name}@${version}`, '--pack-destination', dir, '--silent'], dir);
  if (!fs.existsSync(tgz)) throw new Error(`npm pack 没产出 ${tgz}`);
  const tmp = fs.mkdtempSync(path.join(cacheDir, 'unpack-'));
  run('tar', ['-xzf', tgz, '-C', tmp], cacheDir);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.cpSync(path.join(tmp, 'package'), dest, { recursive: true });
  fs.rmSync(tmp, { recursive: true, force: true });
}

async function ripgrep(key) {
  const { file, sha256: expected } = RIPGREP[key];
  const dir = path.join(cacheDir, 'ripgrep');
  fs.mkdirSync(dir, { recursive: true });
  const archive = path.join(dir, file);
  if (!fs.existsSync(archive) || sha256(archive) !== expected) {
    const url = `https://github.com/BurntSushi/ripgrep/releases/download/${RIPGREP_VERSION}/${file}`;
    console.log(`[stage] 下载 ${url}`);
    const res = await fetch(url);
    if (!res.ok) throw new Error(`下载 ripgrep 失败：${res.status} ${url}`);
    fs.writeFileSync(archive, Buffer.from(await res.arrayBuffer()));
  }
  const actual = sha256(archive);
  if (actual !== expected) {
    fs.rmSync(archive, { force: true });
    throw new Error(`ripgrep 校验失败：${file} 应为 ${expected}，实际 ${actual}`);
  }
  const out = path.join(dir, key);
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(out, { recursive: true });
  // Windows 10 起自带的 tar（bsdtar）也能解 zip；写全路径，免得 PATH 里先撞上 Git 带的 GNU tar（它把 D: 当远程主机）
  const tar = isWin ? path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : 'tar';
  run(tar, ['-xf', archive, '-C', out], dir);
  const exe = key.startsWith('win32') ? 'rg.exe' : 'rg';
  const bin = path.join(out, file.replace(/\.(tar\.gz|zip)$/, ''), exe);
  if (!fs.existsSync(bin)) throw new Error(`ripgrep 压缩包里没找到 ${exe}`);
  return bin;
}

async function stageResources() {
  // 目标名不以点开头，免得打包时被当成隐藏文件滤掉
  copyFresh(path.join(repo, 'packages', 'agent', '.pi'), path.join(resDir, 'pi-config'));

  const binDir = path.join(resDir, 'bin');
  fs.mkdirSync(binDir, { recursive: true });
  const bins = [];
  for (const arch of target.archs) bins.push(await ripgrep(`${target.os}-${arch}`));
  if (target.os === 'darwin') {
    const rg = path.join(binDir, 'rg');
    run('lipo', ['-create', '-output', rg, ...bins], cacheDir);
    fs.chmodSync(rg, 0o755);
  } else {
    fs.copyFileSync(bins[0], path.join(binDir, 'rg.exe'));
  }
}

fs.rmSync(appDir, { recursive: true, force: true });
fs.rmSync(resDir, { recursive: true, force: true });
fs.mkdirSync(appDir, { recursive: true });
fs.mkdirSync(cacheDir, { recursive: true });
stageApp();
await stageResources();
console.log(`[stage] ${targetName} 就绪：${path.relative(repo, buildDir)}`);
