/**
 * wiki/watch — wiki 目录的文件监听（主题即文件夹 · 批 3，方案第九节）。
 *
 * 用户在访达里挪 / 删 / 放进来文件，app 要跟上；app 自己写盘产生的事件则不该再回头处理一遍。
 * 两件事都在这里：
 *   · 自写登记：本文件里的写盘 / 挪动 / 删除命令在动手前（和动完之后）登记绝对路径，2 秒内这些路径
 *     （登记成「前缀」的连同底下的一切）收到的事件一律丢掉。登记表是进程内的：主进程里跑的命令（界面经
 *     IPC 调来的、MCP 中转调来的）都算自写；助手子进程直接写盘不在这张表里，按外部改动处理（本来就该刷新）。
 *   · 监听：fs.watch(root, { recursive: true })，300ms 防抖攒成一批 rel（正斜杠）交给回调。
 *     隐藏项（`.git/`、`.reading/`、`.DS_Store`、`.~lock` 之类）与编辑器临时文件（`~$*`、`*.swp`、`*~`）不报。
 *     平台不支持递归监听（老 Linux）就不监听、记一条日志，界面只靠窗口聚焦时的全量重读兜底。
 * 主进程那层（packages/desktop/src/wikiWatcher.ts）只管起停与转发 IPC。
 */

import fs from 'node:fs';
import path from 'node:path';

/** 自写登记的有效期 */
export const SELF_WRITE_TTL_MS = 2000;

/** 防抖窗口：一次拖拽 / 保存在盘上往往是一串事件 */
export const WATCH_DEBOUNCE_MS = 300;

interface SelfWrite {
  until: number;
  /** 为真时连同底下的一切（挪动、删除整个文件夹） */
  prefix: boolean;
}

const selfWrites = new Map<string, SelfWrite>();

/** 统一成可比的形状：NFC（访达报上来的名字可能是分解形式）、去掉末尾分隔符 */
function normAbs(p: string): string {
  return path.normalize(p).normalize('NFC').replace(/[\\/]+$/, '');
}

function sweep(now: number): void {
  for (const [key, entry] of selfWrites) if (entry.until <= now) selfWrites.delete(key);
}

/**
 * 登记一次 app 自己的写盘（绝对路径）。prefix 为真时底下的路径一并算（挪动 / 删除文件夹）。
 * 同一路径再登记一次就从现在起重新计时（大文件复制完再登记一次，别让开头那次先过期）。
 */
export function noteSelfWrite(absPath: string, opts: { prefix?: boolean; now?: number } = {}): void {
  const now = opts.now ?? Date.now();
  sweep(now);
  const key = normAbs(absPath);
  const prev = selfWrites.get(key);
  selfWrites.set(key, { until: now + SELF_WRITE_TTL_MS, prefix: !!opts.prefix || !!prev?.prefix });
}

/** 这个绝对路径上的事件是不是 app 自己刚写出来的 */
export function isSelfWrite(absPath: string, now: number = Date.now()): boolean {
  const key = normAbs(absPath);
  for (const [registered, entry] of selfWrites) {
    if (entry.until <= now) continue;
    if (registered === key) return true;
    if (entry.prefix && (key.startsWith(`${registered}/`) || key.startsWith(`${registered}\\`))) return true;
  }
  return false;
}

/** 仅测试用 */
export function __resetSelfWrites(): void {
  selfWrites.clear();
}

/**
 * 监听不报的 rel：任何一段是隐藏项（`.git/`、`.reading/`、`.DS_Store`、`.gitkeep`、写主题文档的临时文件……），
 * 或文件名是编辑器临时文件（Office 的 `~$x.docx`、vim 的 `x.swp`、各种 `x~`）。
 */
export function isIgnoredWikiRel(rel: string): boolean {
  const segs = rel.split(/[\\/]/).filter(Boolean);
  if (segs.length === 0) return true;
  if (segs.some(seg => seg.startsWith('.'))) return true;
  const name = segs[segs.length - 1];
  return name.startsWith('~$') || /\.swp$/i.test(name) || name.endsWith('~');
}

export interface WikiWatchHandle {
  close: () => void;
}

/** fs.watch 的子集（测试注入假的） */
export type WatchFn = (
  root: string,
  options: { recursive: boolean },
  listener: (event: string, filename: string | Buffer | null) => void,
) => { close: () => void; on: (event: 'error', cb: (err: Error) => void) => unknown };

export interface WikiWatchOptions {
  /** 一批变化：rel（正斜杠，NFC），已去重、已去掉忽略项与自写 */
  onChange: (rels: string[]) => void;
  watch?: WatchFn;
  debounceMs?: number;
  log?: (message: string) => void;
}

/**
 * 开始监听 wiki 根（调用方传进来的应是 realpath 过的根：自写登记表里的路径都按 realpath 记）。
 * 平台不支持递归监听、或根读不了，返回 null（只记日志，不抛）。
 */
export function startWikiWatch(rootC: string, opts: WikiWatchOptions): WikiWatchHandle | null {
  const log = opts.log ?? (message => console.warn(message));
  const watch = opts.watch ?? (fs.watch as unknown as WatchFn);
  const delay = opts.debounceMs ?? WATCH_DEBOUNCE_MS;
  let pending = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let closed = false;

  const flush = () => {
    timer = null;
    if (closed || pending.size === 0) return;
    const rels = [...pending];
    pending = new Set();
    try {
      opts.onChange(rels);
    } catch (e) {
      log(`[wikiWatch] onChange failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  const onEvent = (_event: string, filename: string | Buffer | null) => {
    if (closed || filename == null) return;
    const raw = typeof filename === 'string' ? filename : filename.toString('utf8');
    const rel = raw.split(/[\\/]/).filter(Boolean).join('/').normalize('NFC');
    if (!rel || isIgnoredWikiRel(rel)) return;
    // 到达时就比：攒到防抖结束再比，2 秒的窗口会被拖拽这类长串事件吃掉一截
    if (isSelfWrite(path.join(rootC, rel))) return;
    pending.add(rel);
    if (timer) clearTimeout(timer);
    timer = setTimeout(flush, delay);
  };

  let watcher: ReturnType<WatchFn>;
  try {
    watcher = watch(rootC, { recursive: true }, onEvent);
  } catch (e) {
    log(`[wikiWatch] recursive watch unavailable, falling back to focus refresh: ${e instanceof Error ? e.message : String(e)}`);
    return null;
  }
  watcher.on('error', err => {
    log(`[wikiWatch] watcher error, stopped: ${err.message}`);
    close();
  });

  function close() {
    if (closed) return;
    closed = true;
    if (timer) clearTimeout(timer);
    timer = null;
    pending.clear();
    try {
      watcher.close();
    } catch { /* 已经关了 */ }
  }

  return { close };
}
