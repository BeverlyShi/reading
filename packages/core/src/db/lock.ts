/**
 * db/lock.ts — 数据目录的实例锁：同一时刻只有一个进程能写一份数据（库、wiki 根、意图日志）。
 *
 * 锁是数据目录下的 `reading.lock`（paths.ts 的 dataLockPath），独占创建（O_EXCL），内容是持锁进程的
 * JSON：进程号、启动时间、版本、身份。谁持锁：
 *  - app 的知识库服务进程：启动时拿，一直拿到退出（runtime.ts）；
 *  - 无头 MCP：只在 app 没开、要在本进程里执行一次工具时拿，执行完就放（packages/mcp/src/dataAccess.ts）。
 *
 * 持锁进程已死（进程号不在了、或是上次开机留下的）就接管；活着就等一会儿（等对方收尾放锁），
 * 还拿不到就抛 DataDirLockedError，由调用方说清楚是谁占着。
 *
 * 不防：数据目录在网络盘上、两台机器同开（host 不同时一律当活着，宁可拒绝）；同一次开机里进程号恰好被
 * 别的进程复用（概率极低，碰上了会误判活着，删掉锁文件即可）。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { dataLockPath } from '../paths.js';

/** 谁拿着锁：app 的服务进程、无头 MCP、评测脚本等 */
export type LockOwnerKind = 'app' | 'mcp' | 'eval' | 'other';

export interface LockHolder {
  pid: number;
  /** app 主进程号（服务进程由它拉起）：「切到那个窗口」用 */
  appPid?: number;
  kind: LockOwnerKind;
  version: string;
  /** 拿锁时刻（ms） */
  startedAt: number;
  /** 本次开机时刻（ms，按 uptime 推算，有几秒误差）：重启电脑后的旧锁一律当死锁 */
  bootAt: number;
  host: string;
  /** 本次持锁的随机号：放锁时核对，免得放掉别人刚接管的锁 */
  token: string;
}

export interface LockOwnerInfo {
  kind: LockOwnerKind;
  version: string;
  appPid?: number;
}

export interface DataDirLock {
  readonly dataDir: string;
  readonly holder: LockHolder;
  /** 放锁（锁文件还是自己的才删）；重复调用无害 */
  release(): void;
}

export class DataDirLockedError extends Error {
  readonly code = 'data_dir_locked';
  constructor(
    readonly dataDir: string,
    /** 占着锁的进程；锁文件读不出来时为 null */
    readonly holder: LockHolder | null,
  ) {
    super(`数据目录正被另一个进程使用（${describeHolder(holder)}）：${dataDir}`);
    this.name = 'DataDirLockedError';
  }
}

/** 给人看的一句：谁占着 */
export function describeHolder(h: LockHolder | null): string {
  if (!h) return '未知进程';
  const who = h.kind === 'app' ? 'Reading app' : h.kind === 'mcp' ? '无头 MCP' : h.kind === 'eval' ? '评测脚本' : '其他进程';
  return `${who} v${h.version}，进程 ${h.appPid ?? h.pid}`;
}

/** 本进程持有的锁（token → 锁文件路径）：进程正常退出时兜底删掉 */
const held = new Map<string, string>();
let exitHookInstalled = false;

function installExitHook(): void {
  if (exitHookInstalled) return;
  exitHookInstalled = true;
  process.on('exit', () => {
    for (const [token, file] of held) releaseFile(file, token);
    held.clear();
  });
}

function bootAt(): number {
  return Date.now() - Math.round(os.uptime() * 1000);
}

/** 读出锁文件；不存在为 undefined，内容坏了（写到一半、手改坏）为 null */
export function readDataDirLock(dataDir: string): LockHolder | null | undefined {
  let raw: string;
  try {
    raw = fs.readFileSync(dataLockPath(dataDir), 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw e;
  }
  try {
    const h = JSON.parse(raw) as LockHolder;
    return typeof h?.pid === 'number' && typeof h.token === 'string' ? h : null;
  } catch {
    return null;
  }
}

function pidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    // EPERM：进程在，只是不归本用户
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** 锁的持有者还活着吗 */
export function holderAlive(h: LockHolder): boolean {
  if (h.host !== os.hostname()) return true; // 别的机器（网络盘）：查不了，当活着
  if (Math.abs(h.bootAt - bootAt()) > 120_000) return false; // 上次开机留下的
  if (h.pid === process.pid) return held.has(h.token); // 自己的进程号：本进程真拿着才算
  return pidAlive(h.pid);
}

/**
 * 锁文件现在算不算被活着的进程拿着。坏文件（写到一半）刚建不久时当活着，免得把别人正在写的锁接管掉。
 * 返回持有者（坏文件为 null）或 false（没人拿 / 死锁，可以接管）。
 */
function liveHolder(dataDir: string): LockHolder | null | false {
  const h = readDataDirLock(dataDir);
  if (h === undefined) return false;
  if (h === null) {
    try {
      const age = Date.now() - fs.statSync(dataLockPath(dataDir)).mtimeMs;
      return age < 5_000 ? null : false;
    } catch {
      return false;
    }
  }
  return holderAlive(h) ? h : false;
}

function releaseFile(file: string, token: string): void {
  try {
    const cur = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<LockHolder>;
    if (cur.token !== token) return; // 已经不是自己的了
    fs.unlinkSync(file);
  } catch {
    /* 文件没了或坏了：不归自己管 */
  }
}

/** 独占创建锁文件；已存在返回 false */
function createLockFile(file: string, holder: LockHolder): boolean {
  let fd: number;
  try {
    fd = fs.openSync(file, 'wx');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'EEXIST') return false;
    throw e;
  }
  try {
    fs.writeSync(fd, JSON.stringify(holder));
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  return true;
}

/**
 * 接管死锁：先独占建一个 `.takeover` 小锁，赢的那个再核一遍「确实是死锁」才删，
 * 两个进程同时发现死锁时只有一个能删、另一个回头重新抢。小锁自己留成孤儿（接管中途崩了）超过 10 秒就清掉。
 */
function takeOverStale(dataDir: string): void {
  const file = dataLockPath(dataDir);
  const guard = `${file}.takeover`;
  let fd: number;
  try {
    fd = fs.openSync(guard, 'wx');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    try {
      if (Date.now() - fs.statSync(guard).mtimeMs > 10_000) fs.unlinkSync(guard);
    } catch { /* 别人刚清掉 */ }
    return;
  }
  fs.closeSync(fd);
  try {
    if (liveHolder(dataDir) === false) {
      try { fs.unlinkSync(file); } catch { /* 已经没了 */ }
    }
  } finally {
    try { fs.unlinkSync(guard); } catch { /* ignore */ }
  }
}

/** 试一次：拿到返回锁，被活着的进程拿着返回 null 和持有者 */
export function tryAcquireDataDirLock(
  dataDir: string,
  owner: LockOwnerInfo,
): { lock: DataDirLock; holder?: undefined } | { lock: null; holder: LockHolder | null } {
  fs.mkdirSync(dataDir, { recursive: true });
  const file = dataLockPath(dataDir);
  for (let attempt = 0; attempt < 3; attempt++) {
    const holder: LockHolder = {
      pid: process.pid,
      ...(owner.appPid ? { appPid: owner.appPid } : {}),
      kind: owner.kind,
      version: owner.version,
      startedAt: Date.now(),
      bootAt: bootAt(),
      host: os.hostname(),
      token: `${process.pid}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`,
    };
    if (createLockFile(file, holder)) {
      held.set(holder.token, file);
      installExitHook();
      let released = false;
      return {
        lock: {
          dataDir,
          holder,
          release() {
            if (released) return;
            released = true;
            held.delete(holder.token);
            releaseFile(file, holder.token);
          },
        },
      };
    }
    const live = liveHolder(dataDir);
    if (live !== false) return { lock: null, holder: live };
    takeOverStale(dataDir);
  }
  const h = readDataDirLock(dataDir);
  return { lock: null, holder: h ?? null };
}

/**
 * 拿锁；被活着的进程拿着就每 200ms 再试，最多等 waitMs（默认不等），还拿不到抛 DataDirLockedError。
 * 等一会儿是给「上一个进程正在收尾」留的：开发版重启窗口、服务崩了重拉、MCP 刚写完。
 */
export async function acquireDataDirLock(
  dataDir: string,
  owner: LockOwnerInfo,
  opts: { waitMs?: number } = {},
): Promise<DataDirLock> {
  const deadline = Date.now() + (opts.waitMs ?? 0);
  for (;;) {
    const r = tryAcquireDataDirLock(dataDir, owner);
    if (r.lock) return r.lock;
    if (Date.now() >= deadline) throw new DataDirLockedError(path.resolve(dataDir), r.holder);
    await new Promise((res) => setTimeout(res, 200));
  }
}
