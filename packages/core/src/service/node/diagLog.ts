/**
 * diagLog.ts — 本地诊断日志：写入、滚动保留、导出三件事。
 *
 * 正式版也写（开发版写到另一个目录，免得和正式版混在一起），只落在本机数据目录，不上传。
 * 记什么：错误、长任务、慢命令、窗口无响应、进程崩溃。只记命令名、耗时、页面类型这类元数据，
 * 不记正文内容、Key、URL 查询串、SQL 参数——调用方负责只传这些字段，这里再兜一道长度截断。
 *
 * 不依赖 Electron：只用 node:fs，目录由调用方给。写入方只有知识库服务进程一个（统一诊断日志）：
 * 服务自己的慢调用 / 失败、主进程（packages/desktop/src/diagMain.ts）与界面送来的记录都经服务落盘；
 * 服务不在（正在重启）时主进程才临时自己追加。导出时主进程直接读目录。
 */

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

export interface DiagRecord {
  /** 记录种类：error / unhandledrejection / longtask / slow-command / unresponsive / process-gone … */
  kind: string;
  /** 来源：main（主进程）/ renderer（界面）/ 其他进程名 */
  src?: string;
  [field: string]: unknown;
}

export interface DiagLogOptions {
  /** 日志目录（绝对路径） */
  dir: string;
  /** 保留天数，按文件名里的日期算 */
  keepDays?: number;
  /** 单日文件上限（字节），超过后当天不再写，只留一条「已截断」 */
  maxBytesPerDay?: number;
  /** 测试用：替换当前时间 */
  now?: () => Date;
}

const FILE_RE = /^diag-(\d{4}-\d{2}-\d{2})\.ndjson$/;
/** 单个字段最长保留的字符数，防止误传大段内容 */
const MAX_FIELD = 2000;

function day(d: Date): string {
  // 用本地日期：用户说「昨天下午卡了」时按本地日期找文件
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** 截断过长字段、丢掉函数等不可序列化值，保证一条记录是一行合法 JSON */
export function sanitize(record: DiagRecord): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(record)) {
    if (v === undefined || typeof v === 'function') continue;
    if (typeof v === 'string') out[k] = v.length > MAX_FIELD ? v.slice(0, MAX_FIELD) + '…' : v;
    else if (typeof v === 'number' || typeof v === 'boolean' || v === null) out[k] = v;
    else {
      try {
        const s = JSON.stringify(v);
        out[k] = s.length > MAX_FIELD ? s.slice(0, MAX_FIELD) + '…' : v;
      } catch {
        out[k] = String(v);
      }
    }
  }
  return out;
}

export class DiagLog {
  readonly dir: string;
  private readonly keepDays: number;
  private readonly maxBytes: number;
  private readonly now: () => Date;
  private queue: Promise<void> = Promise.resolve();
  /** 当天已写字节数（懒加载自文件大小） */
  private written = new Map<string, number>();
  private truncated = new Set<string>();
  private failed = false;

  constructor(opts: DiagLogOptions) {
    this.dir = opts.dir;
    this.keepDays = opts.keepDays ?? 7;
    this.maxBytes = opts.maxBytesPerDay ?? 5 * 1024 * 1024;
    this.now = opts.now ?? (() => new Date());
  }

  fileFor(date: Date): string {
    return path.join(this.dir, `diag-${day(date)}.ndjson`);
  }

  /** 追加一条记录。串行写，永不抛错（诊断日志自己坏了不能把 app 带崩） */
  write(record: DiagRecord): Promise<void> {
    if (this.failed) return this.queue;
    const now = this.now();
    const line = JSON.stringify({ ts: now.toISOString(), ...sanitize(record) }) + '\n';
    const file = this.fileFor(now);
    this.queue = this.queue.then(async () => {
      try {
        if (this.truncated.has(file)) return;
        let size = this.written.get(file);
        if (size === undefined) {
          await fsp.mkdir(this.dir, { recursive: true });
          size = await fsp.stat(file).then(s => s.size, () => 0);
        }
        const bytes = Buffer.byteLength(line);
        if (size + bytes > this.maxBytes) {
          this.truncated.add(file);
          await fsp.appendFile(file, JSON.stringify({ ts: now.toISOString(), kind: 'truncated', reason: 'daily size cap' }) + '\n');
          return;
        }
        await fsp.appendFile(file, line);
        this.written.set(file, size + bytes);
      } catch {
        // 磁盘满、权限问题：这次运行不再写
        this.failed = true;
      }
    });
    return this.queue;
  }

  /** 同步写一条（进程马上要退出时用，比如崩溃前） */
  writeSync(record: DiagRecord): void {
    try {
      const now = this.now();
      fs.mkdirSync(this.dir, { recursive: true });
      fs.appendFileSync(this.fileFor(now), JSON.stringify({ ts: now.toISOString(), ...sanitize(record) }) + '\n');
    } catch {
      /* 同上：不抛 */
    }
  }

  /** 等前面排队的写完 */
  flush(): Promise<void> {
    return this.queue;
  }

  /** 删掉超过保留天数的文件，返回删了几个 */
  async prune(): Promise<number> {
    const cutoff = new Date(this.now());
    cutoff.setDate(cutoff.getDate() - this.keepDays);
    const cutoffDay = day(cutoff);
    let removed = 0;
    for (const name of await this.list()) {
      const m = FILE_RE.exec(name);
      if (m && m[1] < cutoffDay) {
        await fsp.rm(path.join(this.dir, name), { force: true });
        removed++;
      }
    }
    return removed;
  }

  /** 目录里的日志文件名，按日期从旧到新 */
  async list(): Promise<string[]> {
    const names = await fsp.readdir(this.dir).catch(() => [] as string[]);
    return names.filter(n => FILE_RE.test(n)).sort();
  }

  /**
   * 拼成一个可以发给开发者的文本：开头是环境信息（一行 JSON），后面按日期原样接上每天的记录。
   * 本身就是 NDJSON，用 jq 能直接查。
   */
  async exportText(header: Record<string, unknown>): Promise<string> {
    await this.flush();
    const parts = [JSON.stringify({ kind: 'export-header', exportedAt: this.now().toISOString(), ...sanitize({ kind: 'export-header', ...header }) })];
    for (const name of await this.list()) {
      const text = await fsp.readFile(path.join(this.dir, name), 'utf8').catch(() => '');
      if (text) parts.push(text.trimEnd());
    }
    return parts.join('\n') + '\n';
  }
}

/** SQL 只留「动词 + 表名」，不记参数和字面值 */
export function sqlShape(sql: string): string {
  const s = sql.trim().replace(/\s+/g, ' ');
  const verb = /^(\w+)/.exec(s)?.[1]?.toUpperCase() ?? '?';
  const table = /\b(?:FROM|INTO|UPDATE|TABLE)\s+["`]?([\w.]+)/i.exec(s)?.[1] ?? '';
  return table ? `${verb} ${table}` : verb;
}
