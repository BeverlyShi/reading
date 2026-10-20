/**
 * updateManifest.ts — Mac 自更新里不碰 Electron 的那几样：读 electron-builder 的 latest-mac.yml、比版本、
 * 算 / 比 sha512、从可执行文件路径找 .app、生成替换用的 shell 脚本。都是纯函数（或只读文件），单测见
 * tests/desktopUpdateManifest.test.ts。流程在 updater.ts。
 */

import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { dirname } from 'node:path';

export interface ManifestFile {
  url: string;
  sha512: string;
  size?: number;
}

export interface UpdateManifest {
  version: string;
  files: ManifestFile[];
  path?: string;
  sha512?: string;
  releaseDate?: string;
  releaseNotes?: string;
}

/** YAML 标量：去引号；单引号里 '' 是一个 '，双引号只处理常见转义 */
function scalar(raw: string): string {
  const v = raw.trim();
  if (v.length >= 2 && v.startsWith("'") && v.endsWith("'")) return v.slice(1, -1).replace(/''/g, "'");
  if (v.length >= 2 && v.startsWith('"') && v.endsWith('"')) {
    return v.slice(1, -1).replace(/\\(["\\nt])/g, (_m, c: string) => (c === 'n' ? '\n' : c === 't' ? '\t' : c));
  }
  return v;
}

function indentOf(line: string): number {
  return line.length - line.trimStart().length;
}

/**
 * 读 latest-mac.yml。只认 electron-builder 写出来的那几种形状：顶层 key: value、files 列表（- url / sha512 / size）、
 * releaseNotes 的单行或 | 块。缺 version 或一个文件都没有算格式不对，抛错。
 */
export function parseUpdateManifest(text: string): UpdateManifest {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const top: Record<string, string> = {};
  const files: Array<Partial<ManifestFile>> = [];
  let releaseNotes: string | undefined;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim() || line.trimStart().startsWith('#') || indentOf(line) > 0) continue;
    const m = /^([A-Za-z0-9_]+):(.*)$/.exec(line);
    if (!m) continue;
    const [, key, rest] = m;

    if (key === 'files') {
      let cur: Partial<ManifestFile> | null = null;
      while (i + 1 < lines.length && (indentOf(lines[i + 1]) > 0 || !lines[i + 1].trim())) {
        const body = lines[++i].trim();
        if (!body) continue;
        const item = /^-\s*(.*)$/.exec(body);
        const field = item ? item[1] : body;
        if (item) {
          cur = {};
          files.push(cur);
        }
        const kv = /^([A-Za-z0-9_]+):(.*)$/.exec(field);
        if (!kv || !cur) continue;
        const value = scalar(kv[2]);
        if (kv[1] === 'url') cur.url = value;
        else if (kv[1] === 'sha512') cur.sha512 = value;
        else if (kv[1] === 'size') cur.size = Number(value);
      }
      continue;
    }

    if (key === 'releaseNotes') {
      const head = rest.trim();
      if (/^[|>][-+]?$/.test(head)) {
        const block: string[] = [];
        while (i + 1 < lines.length && (indentOf(lines[i + 1]) > 0 || !lines[i + 1].trim())) block.push(lines[++i]);
        const pad = Math.min(...block.filter(l => l.trim()).map(indentOf));
        const joined = block.map(l => l.slice(Number.isFinite(pad) ? pad : 0)).join(head.startsWith('>') ? ' ' : '\n');
        releaseNotes = joined.replace(/\s+$/, '');
      } else {
        releaseNotes = scalar(head);
      }
      continue;
    }

    top[key] = scalar(rest);
  }

  const version = top.version;
  const valid = files.filter((f): f is ManifestFile => Boolean(f.url && f.sha512));
  if (!version || valid.length === 0) throw new Error('更新清单格式不对（缺 version 或 files）');
  return {
    version,
    files: valid,
    ...(top.path ? { path: top.path } : {}),
    ...(top.sha512 ? { sha512: top.sha512 } : {}),
    ...(top.releaseDate ? { releaseDate: top.releaseDate } : {}),
    ...(releaseNotes ? { releaseNotes } : {}),
  };
}

/** Mac 自更新用的那个 zip（dmg 只给人手动装） */
export function pickZip(manifest: UpdateManifest): ManifestFile | null {
  return manifest.files.find(f => /\.zip$/i.test(f.url.split('?')[0])) ?? null;
}

interface Parsed {
  core: number[];
  pre: string[];
}

function parseVersion(v: string): Parsed | null {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(v.trim());
  if (!m) return null;
  return { core: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] ? m[4].split('.') : [] };
}

/** semver 比较：a 新于 b 返回正数，相同 0，旧于 b 负数。认不出的版本号一律当相同（不升级） */
export function compareVersions(a: string, b: string): number {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  if (!pa || !pb) return 0;
  for (let i = 0; i < 3; i++) {
    if (pa.core[i] !== pb.core[i]) return pa.core[i] - pb.core[i];
  }
  // 正式版新于同号的预发布版
  if (!pa.pre.length || !pb.pre.length) return pb.pre.length - pa.pre.length;
  for (let i = 0; i < Math.max(pa.pre.length, pb.pre.length); i++) {
    const x = pa.pre[i];
    const y = pb.pre[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    const nx = /^\d+$/.test(x);
    const ny = /^\d+$/.test(y);
    if (nx && ny) {
      if (Number(x) !== Number(y)) return Number(x) - Number(y);
    } else if (nx !== ny) {
      return nx ? -1 : 1;
    } else if (x !== y) {
      return x < y ? -1 : 1;
    }
  }
  return 0;
}

/** 文件的 sha512（base64，和 yml 里的写法一致） */
export function sha512OfFile(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha512');
    createReadStream(file)
      .on('data', chunk => hash.update(chunk))
      .on('error', reject)
      .on('end', () => resolve(hash.digest('base64')));
  });
}

/** 两个 base64 的 sha512 是否相同（容忍首尾空白；长度不对直接不同） */
export function sha512Matches(actual: string, expected: string): boolean {
  const a = actual.trim();
  const e = expected.trim();
  return a.length === 88 && a === e;
}

/** 可执行文件路径 → 所在的 .app（…/X.app/Contents/MacOS/X → …/X.app）；不在 .app 里跑返回 null */
export function appBundleOf(execPath: string): string | null {
  const m = /^(.*?\.app)\/Contents\/MacOS\/[^/]+$/.exec(execPath);
  return m ? m[1] : null;
}

/**
 * 当前 .app 能不能被原地替换：在 .app 里跑、不在 App Translocation 里（从「下载」直接打开的隔离副本，只读）、
 * 自己和所在目录都可写。能就返回 .app 路径，不能返回 null（界面改给「去下载」）
 */
export async function selfInstallTarget(execPath: string, canWrite: (p: string) => Promise<boolean>): Promise<string | null> {
  const bundle = appBundleOf(execPath);
  if (!bundle || bundle.includes('/AppTranslocation/')) return null;
  if (!(await canWrite(bundle)) || !(await canWrite(dirname(bundle)))) return null;
  return bundle;
}

/** 新进程要带上的环境变量（冒烟隔离用：数据目录、钥匙串服务名、更新源）；用户正常使用时都不设 */
export const RELAUNCH_ENV = ['READING_DATA_DIR', 'READING_KEYRING_SERVICE', 'WENJI_UPDATE_URL'] as const;

/**
 * 替换 .app 的脚本（/bin/sh 跑，参数：当前进程 pid、新 .app、要替换的 .app）。
 * 先把新 app 拷到目标旁边（同一目录，后面两步 mv 都是原子的改名）→ 等旧进程退出 → 旧的挪开、新的放上，
 * 第二步失败就挪回去 → 去掉隔离属性 → 打开。任何一步失败都重新打开原来那个 app。
 */
export function macInstallScript(): string {
  return `#!/bin/sh
PID="$1"
NEW="$2"
TARGET="$3"
DIR=$(dirname "$TARGET")
NAME=$(basename "$TARGET" .app)
STAGE="$DIR/.$NAME-update-$$.app"
BACKUP="$DIR/.$NAME-old-$$.app"

relaunch() {
  set -- -n -a "$1"
  for name in ${RELAUNCH_ENV.join(' ')}; do
    eval "value=\\\${$name:-}"
    if [ -n "$value" ]; then set -- "$@" --env "$name=$value"; fi
  done
  echo "open $*"
  open "$@"
}

echo "update: $NEW -> $TARGET (wait pid $PID)"
rm -rf "$STAGE"
if ! ditto "$NEW" "$STAGE"; then
  echo "copy failed"
  rm -rf "$STAGE"
  exit 1
fi

i=0
while kill -0 "$PID" 2>/dev/null; do
  i=$((i + 1))
  if [ "$i" -gt 600 ]; then
    echo "timeout waiting for pid $PID"
    rm -rf "$STAGE"
    exit 1
  fi
  sleep 0.2
done

if ! mv "$TARGET" "$BACKUP"; then
  echo "move old app failed"
  rm -rf "$STAGE"
  relaunch "$TARGET"
  exit 1
fi
if ! mv "$STAGE" "$TARGET"; then
  echo "move new app failed, rolling back"
  mv "$BACKUP" "$TARGET"
  rm -rf "$STAGE"
  relaunch "$TARGET"
  exit 1
fi
xattr -dr com.apple.quarantine "$TARGET" 2>/dev/null
rm -rf "$BACKUP"
rm -rf "$(dirname "$NEW")"
echo "installed"
relaunch "$TARGET"
`;
}
