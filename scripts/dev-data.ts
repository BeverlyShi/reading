/**
 * dev-data.ts — 开发版的数据目录：给 pnpm dev:branch / pnpm sw 建「真实数据的快照」。
 *
 * 用法（脚本里用 node --import tsx/esm 跑，cwd 为主仓库根）：
 *   snapshot <目标目录> [--fresh]   没有就建一份快照（有了就复用；--fresh 删掉重建），最后一行输出目标目录
 *   locked [<目录>]                 目录（默认真实数据目录）被活着的进程锁着：退出码 0，并输出是谁；否则 1
 *   prune <快照根> <worktrees 根>   删掉对应 worktree 已经不在的快照（_preview 除外）
 *
 * 快照怎么建：
 *  - 库：只读打开真实库，VACUUM INTO 到快照（与 app 的备份同一个办法：连同 WAL 里的写，一份自洽的库；
 *    正式版开着也能拷）。
 *  - 数据目录里别的东西（照片、文章图片、画布素材、电子书缓存……）逐项拷；备份、日志、意图日志、锁不拷。
 *  - wiki 根整份拷到快照的 wiki/。Mac 上用 `cp -c`（APFS 克隆，几乎不占空间，改了才各自占）。
 *  - 快照库里所有指向旧 wiki 根、旧数据目录的绝对路径改指快照里的拷贝：wiki_root 设置、按根记的设置键
 *    （wiki_content_version:<根> 等）、wiki_page_state.root、books.file_path、photos.* 等。办法是对每张普通表的
 *    文本列做前缀替换，免得漏列；FTS 虚表与影子表跳过。
 *  - 指向这两处之外的路径（原始媒体、照片来源）不动：只读引用，不会被写。
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { describeHolder, readDataDirLock, holderAlive } from '../packages/core/src/db/lock.js';
import { dataLockPath, dbPath, defaultAppDataDir } from '../packages/core/src/paths.js';

const MARKER = '.snapshot.json';
/** 数据目录里不拷的：库（另走 VACUUM INTO）、锁、备份、日志、意图日志 */
const SKIP = new Set(['reading-sby.db', 'reading-sby.db-wal', 'reading-sby.db-shm', 'reading-sby.db-journal', 'backups', 'logs', 'service']);

const log = (m: string) => process.stderr.write(`${m}\n`);

/** 真实数据目录：READING_SNAPSHOT_SOURCE 只给测试用 */
function sourceDir(): string {
  return process.env.READING_SNAPSHOT_SOURCE?.trim() || defaultAppDataDir();
}

/** 拷一项（文件或目录）。Mac 先试 APFS 克隆，不行再普通拷 */
function copyEntry(from: string, to: string): void {
  if (process.platform === 'darwin') {
    try {
      execFileSync('cp', ['-c', '-R', from, to], { stdio: 'ignore' });
      return;
    } catch {
      /* 不是 APFS 或跨卷：退回普通拷贝 */
    }
  }
  execFileSync('cp', ['-R', from, to], { stdio: 'inherit' });
}

function liveHolder(dir: string) {
  const h = readDataDirLock(dir);
  if (h === undefined) return undefined;
  if (h === null) return null; // 坏锁文件：当有人
  return holderAlive(h) ? h : undefined;
}

const q = (name: string) => `"${name.replace(/"/g, '""')}"`;

/** 对每张普通表的文本列，把 old（整值或 old/ 开头、或中间出现 old/）换成 new */
function rewritePrefix(db: DatabaseSync, from: string, to: string): number {
  let changed = 0;
  const tables = db.prepare("SELECT name, type FROM pragma_table_list WHERE schema = 'main'").all() as Array<{ name: string; type: string }>;
  for (const t of tables) {
    if (t.type !== 'table' || t.name.startsWith('sqlite_')) continue;
    const cols = db.prepare(`SELECT name, type FROM pragma_table_info(?)`).all(t.name) as Array<{ name: string; type: string }>;
    for (const c of cols) {
      const ty = (c.type || '').toUpperCase();
      if (ty && !/CHAR|CLOB|TEXT/.test(ty)) continue;
      const col = q(c.name);
      const r = db
        .prepare(
          `UPDATE ${q(t.name)} SET ${col} = CASE WHEN ${col} = ? THEN ? ELSE replace(${col}, ?, ?) END ` +
            `WHERE typeof(${col}) = 'text' AND (${col} = ? OR instr(${col}, ?) > 0)`,
        )
        .run(from, to, `${from}/`, `${to}/`, from, `${from}/`);
      changed += Number(r.changes);
    }
  }
  // 按根记的设置键：<前缀>:<根>
  const keys = db.prepare('SELECT key FROM settings').all() as Array<{ key: string }>;
  for (const { key } of keys) {
    if (key.endsWith(`:${from}`)) {
      db.prepare('UPDATE settings SET key = ? WHERE key = ?').run(`${key.slice(0, -from.length)}${to}`, key);
      changed++;
    }
  }
  return changed;
}

function snapshot(target: string, fresh: boolean): void {
  const src = path.resolve(sourceDir());
  target = path.resolve(target);
  if (target === src) throw new Error(`快照目录不能是真实数据目录本身：${target}`);
  if (fs.existsSync(path.join(target, MARKER)) && !fresh) {
    log(`▶ 复用开发数据快照：${target}（要重新拷加 --fresh-data）`);
    console.log(target);
    return;
  }
  if (fs.existsSync(target)) {
    const h = liveHolder(target);
    if (h !== undefined) throw new Error(`快照正被使用（${describeHolder(h)}），先关掉那个窗口再重建：${target}`);
    fs.rmSync(target, { recursive: true, force: true });
  }
  fs.mkdirSync(target, { recursive: true });
  log(`▶ 从真实数据建快照：${src} → ${target}`);

  if (fs.existsSync(src)) {
    for (const name of fs.readdirSync(src)) {
      if (SKIP.has(name) || name.startsWith(path.basename(dataLockPath(src)))) continue;
      copyEntry(path.join(src, name), path.join(target, name));
    }
  }

  const srcDb = dbPath(src);
  if (!fs.existsSync(srcDb)) {
    log('  真实库还不存在：快照里是空库，开发版首次启动会自己建表');
  } else {
    const ro = new DatabaseSync(srcDb, { readOnly: true });
    try {
      ro.exec(`VACUUM INTO '${dbPath(target).replace(/'/g, "''")}'`);
    } finally {
      ro.close();
    }
    const db = new DatabaseSync(dbPath(target));
    try {
      const row = db.prepare("SELECT value FROM settings WHERE key = 'wiki_root'").get() as { value?: string } | undefined;
      const wikiRoot = row?.value?.trim();
      const maps: Array<[string, string]> = [[src, target]];
      if (wikiRoot && fs.existsSync(wikiRoot)) {
        const realRoot = path.resolve(wikiRoot);
        if (!realRoot.startsWith(`${src}/`)) {
          const newRoot = path.join(target, 'wiki');
          log(`  拷 wiki 根：${realRoot} → ${newRoot}${process.platform === 'darwin' ? '（APFS 克隆）' : ''}`);
          copyEntry(realRoot, newRoot);
          maps.push([wikiRoot, newRoot]);
        }
      } else if (wikiRoot) {
        log(`  ⚠ 库里的 wiki 根不存在（${wikiRoot}），没拷`);
      }
      // 长的先换：wiki 根在数据目录里面时不被数据目录那条先吃掉
      maps.sort((a, b) => b[0].length - a[0].length);
      db.exec('BEGIN');
      let n = 0;
      for (const [from, to] of maps) n += rewritePrefix(db, from, to);
      db.exec('COMMIT');
      log(`  改写了 ${n} 处指向真实数据的路径`);
      fs.writeFileSync(
        path.join(target, MARKER),
        JSON.stringify({ source: src, wikiRoot: wikiRoot ?? null, createdAt: new Date().toISOString() }, null, 2),
      );
    } finally {
      db.close();
    }
  }
  if (!fs.existsSync(path.join(target, MARKER))) {
    fs.writeFileSync(path.join(target, MARKER), JSON.stringify({ source: src, wikiRoot: null, createdAt: new Date().toISOString() }, null, 2));
  }
  console.log(target);
}

function locked(dir: string | undefined): number {
  const h = liveHolder(path.resolve(dir || sourceDir()));
  if (h === undefined) return 1;
  console.log(describeHolder(h));
  return 0;
}

function prune(root: string, worktrees: string): void {
  if (!fs.existsSync(root)) return;
  for (const name of fs.readdirSync(root)) {
    if (name === '_preview' || name.startsWith('.')) continue;
    if (fs.existsSync(path.join(worktrees, name))) continue;
    const dir = path.join(root, name);
    if (liveHolder(dir) !== undefined) continue;
    log(`▶ 清掉没有 worktree 的开发数据快照：${dir}`);
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const [cmd, ...args] = process.argv.slice(2);
try {
  if (cmd === 'snapshot' && args[0]) snapshot(args[0], args.includes('--fresh'));
  else if (cmd === 'locked') process.exitCode = locked(args[0]);
  else if (cmd === 'prune' && args[0] && args[1]) prune(args[0], args[1]);
  else {
    log('用法：dev-data.ts snapshot <目录> [--fresh] | locked [<目录>] | prune <快照根> <worktrees 根>');
    process.exitCode = 2;
  }
} catch (e) {
  log(`✗ ${e instanceof Error ? e.message : String(e)}`);
  process.exitCode = 1;
}
