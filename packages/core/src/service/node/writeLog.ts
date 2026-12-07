/**
 * 写入流水（架构 v2 任务 B6）：每个写操作在诊断日志里留一条 `write`——操作名、发起方、路径、结局、耗时，不记正文。
 * 出了「这页怎么变成这样了」「谁删的」一类问题，导出诊断日志按时间对一遍就知道是界面、助手还是 MCP 干的。
 *
 * 记哪些：
 *   · 契约里的 command（models.* 除外，那是调模型不是写数据；它们另有 model-call 记录）；
 *   · 过渡期的 x.cmd（记成 `x.cmd:<命令名>`）与 x.backup.restore；
 *   · 过渡期的裸 SQL 写（INSERT / UPDATE / DELETE …）：量大，按「动词 + 表名 × 发起方」每分钟并成一条（n 次、失败几次）。
 * 路径：只从参数里挑名字像路径的字段（path、from、to、rel…）的字符串，别的参数一概不碰。
 */
import { SERVICE_OPS, isServiceOp } from '../../api/registry.js';
import type { CallRecord } from '../server.js';
import type { DiagRecord } from './diagLog.js';
import { sqlShape } from './diagLog.js';

/** 不算写的 command 领域 */
const SKIP_DOMAINS = new Set(['models']);
/** 当写记的内部操作 */
const EXTRA_WRITES = new Set(['x.backup.restore']);
const PATH_KEY = /^(path|paths|rel|rels|relpath|from|to|frompath|topath|oldpath|newpath|root|dir|folder|dest|target)$/i;
const MAX_PATHS = 10;
const MAX_PATH_LEN = 300;
const WRITE_VERB = /^(INSERT|UPDATE|DELETE|REPLACE|CREATE|DROP|ALTER)\b/;
/** 裸 SQL 写并条的间隔 */
export const SQL_FLUSH_MS = 60_000;

/** 从参数里挑路径（顶层与下一层对象），只要字符串或字符串数组 */
export function pickPaths(args: unknown): string[] {
  const out: string[] = [];
  const take = (v: unknown) => {
    if (out.length >= MAX_PATHS) return;
    if (typeof v === 'string' && v) out.push(v.length > MAX_PATH_LEN ? v.slice(0, MAX_PATH_LEN) + '…' : v);
    else if (Array.isArray(v)) for (const x of v) if (typeof x === 'string') take(x);
  };
  const scan = (obj: unknown, depth: number) => {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return;
    for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
      if (PATH_KEY.test(k)) take(v);
      else if (depth < 1 && v && typeof v === 'object' && !Array.isArray(v)) scan(v, depth + 1);
    }
  };
  scan(args, 0);
  return out;
}

/** 这个调用算不算写，算的话记成什么名字 */
export function writeName(r: Pick<CallRecord, 'op' | 'args'>): string | null {
  if (EXTRA_WRITES.has(r.op)) return r.op;
  if (r.op === 'x.cmd') {
    const cmd = (r.args as { cmd?: unknown } | null)?.cmd;
    return `x.cmd:${typeof cmd === 'string' ? cmd : '?'}`;
  }
  if (!isServiceOp(r.op)) return null;
  if (SERVICE_OPS[r.op].kind !== 'command') return null;
  return SKIP_DOMAINS.has(r.op.split('.')[0]) ? null : r.op;
}

export class WriteLog {
  private sql = new Map<string, { name: string; origin: string; n: number; failed: number }>();
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly note: (r: DiagRecord) => void, private readonly flushMs = SQL_FLUSH_MS) {}

  noteCall(r: CallRecord): void {
    const name = writeName(r);
    if (!name) return;
    const paths = r.op === 'x.cmd' ? [] : pickPaths(r.args);
    this.note({
      kind: 'write',
      name,
      origin: r.origin,
      ok: !r.error,
      ms: r.ms,
      ...(r.error ? { code: r.error } : {}),
      ...(paths.length ? { paths } : {}),
    });
  }

  /** 过渡期裸 SQL：只记写语句，按「动词 + 表名 × 发起方」并条 */
  noteSql(sql: string, origin: string, ok: boolean): void {
    const shape = sqlShape(sql);
    if (!WRITE_VERB.test(shape)) return;
    const key = `${shape}\u0000${origin}`;
    let e = this.sql.get(key);
    if (!e) this.sql.set(key, (e = { name: shape, origin, n: 0, failed: 0 }));
    e.n++;
    if (!ok) e.failed++;
    if (!this.timer) {
      this.timer = setTimeout(() => this.flush(), this.flushMs);
      (this.timer as { unref?: () => void }).unref?.();
    }
  }

  flush(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    for (const e of this.sql.values()) {
      this.note({ kind: 'write', via: 'sql', name: e.name, origin: e.origin, n: e.n, ...(e.failed ? { failed: e.failed } : {}) });
    }
    this.sql.clear();
  }

  close(): void {
    this.flush();
  }
}
