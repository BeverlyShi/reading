/**
 * updater-manifest.mjs — 生成 Tauri 自动更新清单（`latest/latest.json`）。
 *
 * 为什么不用 tauri-action 自带的那份：它生成的下载地址指向 GitHub Releases 的附件，
 * 仓库是 private，已装的 app 下不动，所以清单由这里自己拼，地址一律指 R2。
 *
 * 两个子命令（流水线里分两处用，见 .github/workflows/release.yml）：
 *   fragment  在某个平台的 bundle 目录里找更新器产物与 .sig，产出该平台的 platforms 片段；
 *   merge     两个平台的片段都到齐后合成完整清单。
 *
 * 纯 Node，不装依赖。
 */
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

/** 同一个 macOS 包（universal）三个 target 都能用，三个 key 都得给，否则对应架构查不到更新 */
const MACOS_KEYS = ['darwin-aarch64', 'darwin-x86_64', 'darwin-universal'];
const WINDOWS_KEY = 'windows-x86_64';

/** 在目录里按后缀找唯一一个文件；找不到就报清楚是哪个目录缺什么 */
function findOne(dir, suffix) {
  if (!fs.existsSync(dir)) {
    throw new Error(`找不到目录 ${dir}：这一步应该在 tauri build 之后跑`);
  }
  const hits = fs.readdirSync(dir).filter(name => name.endsWith(suffix));
  if (hits.length === 0) {
    throw new Error(`${dir} 里没有 *${suffix}：确认 tauri.conf.json 的 bundle.createUpdaterArtifacts 是 true`);
  }
  if (hits.length > 1) {
    throw new Error(`${dir} 里有多个 *${suffix}（${hits.join(', ')}），无法确定用哪个`);
  }
  return path.join(dir, hits[0]);
}

function readSignature(artifactPath) {
  const sigPath = `${artifactPath}.sig`;
  if (!fs.existsSync(sigPath)) {
    throw new Error(`缺少签名文件 ${sigPath}：确认 CI 里配了 TAURI_SIGNING_PRIVATE_KEY`);
  }
  return fs.readFileSync(sigPath, 'utf8').trim();
}

/**
 * 产出某个平台的 platforms 片段。
 * @param {{ platform: 'macos' | 'windows', version: string, bundleDir: string, baseUrl: string }} options
 */
export function buildFragment({ platform, version, bundleDir, baseUrl }) {
  const base = baseUrl.replace(/\/+$/, '');
  if (platform === 'macos') {
    // 更新走 .app.tar.gz（原地替换 .app），dmg 只给人下载装
    const artifact = findOne(path.join(bundleDir, 'macos'), '.app.tar.gz');
    const entry = {
      signature: readSignature(artifact),
      url: `${base}/releases/${version}/${path.basename(artifact)}`,
    };
    return Object.fromEntries(MACOS_KEYS.map(key => [key, { ...entry }]));
  }
  if (platform === 'windows') {
    const artifact = findOne(path.join(bundleDir, 'nsis'), '-setup.exe');
    return {
      [WINDOWS_KEY]: {
        signature: readSignature(artifact),
        url: `${base}/releases/${version}/${path.basename(artifact)}`,
      },
    };
  }
  throw new Error(`不认识的平台 ${platform}（只支持 macos / windows）`);
}

/**
 * 合成完整清单。
 * @param {{ version: string, notes: string, fragments: object[], pubDate?: string }} options
 */
export function mergeManifest({ version, notes, fragments, pubDate }) {
  const platforms = Object.assign({}, ...fragments);
  if (Object.keys(platforms).length === 0) {
    throw new Error('没有任何平台片段：两个平台都没出更新器产物，这份清单发出去等于空转');
  }
  return {
    version,
    notes,
    pub_date: pubDate ?? new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
    platforms,
  };
}

// ── CLI ──

function parseArgs(argv) {
  const flags = {};
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith('--')) {
      flags[arg.slice(2)] = argv[++i];
    } else {
      positional.push(arg);
    }
  }
  return { flags, positional };
}

function need(flags, name) {
  const value = flags[name];
  if (!value) throw new Error(`缺少参数 --${name}`);
  return value;
}

function main(argv) {
  const [command, ...rest] = argv;
  const { flags, positional } = parseArgs(rest);

  if (command === 'fragment') {
    const fragment = buildFragment({
      platform: need(flags, 'platform'),
      version: need(flags, 'version'),
      bundleDir: need(flags, 'bundle-dir'),
      baseUrl: need(flags, 'base-url'),
    });
    fs.writeFileSync(need(flags, 'out'), `${JSON.stringify(fragment, null, 2)}\n`);
    return;
  }

  if (command === 'merge') {
    const fragments = positional.map(file => JSON.parse(fs.readFileSync(file, 'utf8')));
    const manifest = mergeManifest({
      version: need(flags, 'version'),
      notes: need(flags, 'notes'),
      fragments,
    });
    fs.writeFileSync(need(flags, 'out'), `${JSON.stringify(manifest, null, 2)}\n`);
    return;
  }

  throw new Error('用法：updater-manifest.mjs fragment|merge …（参数见文件头注释）');
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(`[updater-manifest] ${error.message}`);
    process.exit(1);
  }
}
