/**
 * 内置助手每轮检查点（架构 v2 · W3，契约 checkpoints.*）。
 *
 * - begin：工作区现状提交一次当基线（wikiCommitHead），记一行 agent_checkpoints（status open），TurnTracker 开始记这一轮
 *   助手动到的路径：经服务的写入（wikiWriteHandlers.apply 里 origin agent 的事务）与 bash 之后的对账（files.reconcile）。
 *   有进行中的一轮时，助手的写入不再一条一提交（apply 去掉 gitCommit 收尾、停笔提交不排），留给 end 合成一个。
 * - end：动到的路径展开成文件（文件夹按盘上现状 ∪ 基线里的），去掉和基线一样的，记每个文件收尾时的指纹（sha256，null = 不在了）
 *   与挪动；提交一次「助手：<用户那句前 40 字>」。
 * - undo：挪动按反方向挪回（Planner.relocate：页面状态、反链、左栏顺序跟着改）；其余文件逐个核对现在还是不是收尾时的样子，
 *   是才恢复成基线那版（.md 走规划器，app 改写口径；别的文件直接写回字节），不是列进 conflicts（force 点名的照样恢复）。
 *   恢复前先提交一次现状，撤销本身记成新的一行（undo_of 指回去），可以再撤销；撤销的撤销把原来那行改回 done。
 *
 * 归属：TurnTracker.active() 给监听判「没人认领的改动」——有助手一轮在跑（含收尾后 GRACE_MS）算 AI，否则算用户（待定 ①）。
 */
import { createHash, randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';

import type { HandlerContext, PartialHandlers } from '../../api/client.js';
import { ApiError } from '../../api/protocol.js';
import { atomicWriteFile, wikiCommitHead, wikiGitIgnored, wikiGitListFiles, wikiGitShow } from '../../wiki/index.js';
import { noteSelfWrite } from '../../wiki/watch.js';
import type { Planner } from '../../wikiWrite/planner.js';
import type { RelMove } from '../../wikiWrite/txn.js';
import type { Repository } from './repository.js';
import type { WikiIndexService } from './wikiIndex.js';

/** 收尾后这么久里监听报上来的改动仍算 AI（bash 最后一步写的盘，监听要防抖 300ms 才报） */
export const GRACE_MS = 2000;
/** 开了不收尾的一轮（助手进程崩了）过这么久不再算在跑 */
export const STALE_TURN_MS = 2 * 60 * 60 * 1000;

interface Turn {
  id: string;
  startedAt: number;
  root: string;
  base: string | null;
  rels: Set<string>;
  moves: RelMove[];
}

/** 进行中的助手轮次：记动到的路径 */
export class TurnTracker {
  private readonly turns = new Map<string, Turn>();
  private graceUntil = 0;

  constructor(private readonly now: () => number = Date.now) {}

  /** 有没有助手一轮在跑（含收尾后的缓冲） */
  active(): boolean {
    return this.open() || this.now() < this.graceUntil;
  }

  /** 有没有进行中的一轮（不含缓冲）：写入是否攒到收尾再提交 */
  open(): boolean {
    const now = this.now();
    for (const [id, turn] of this.turns) if (now - turn.startedAt > STALE_TURN_MS) this.turns.delete(id);
    return this.turns.size > 0;
  }

  start(turn: Omit<Turn, 'rels' | 'moves' | 'startedAt'>): void {
    this.turns.set(turn.id, { ...turn, startedAt: this.now(), rels: new Set(), moves: [] });
  }

  get(id: string): Turn | null {
    return this.turns.get(id) ?? null;
  }

  finish(id: string): Turn | null {
    const turn = this.turns.get(id) ?? null;
    this.turns.delete(id);
    this.graceUntil = this.now() + GRACE_MS;
    return turn;
  }

  /** 助手动到了这些路径（文件或文件夹），以及这些挪动 */
  track(rels: Iterable<string>, moves: readonly RelMove[] = []): void {
    const list = [...rels];
    for (const turn of this.turns.values()) {
      for (const rel of list) if (rel) turn.rels.add(rel);
      for (const move of moves) {
        if (move.from === move.to || turn.moves.some(m => m.from === move.from && m.to === move.to)) continue;
        turn.moves.push({ from: move.from, to: move.to });
        turn.rels.add(move.from);
        turn.rels.add(move.to);
      }
    }
  }
}

interface FileAfter {
  rel: string;
  /** 收尾时的 sha256；null = 收尾时不在 */
  after: string | null;
}

interface Row {
  id: string;
  root: string;
  prompt: string;
  base_commit: string | null;
  files: string;
  moves: string;
  status: string;
  undo_of: string | null;
}

export interface CheckpointDeps {
  wiki: WikiIndexService;
  repo: Pick<Repository, 'db'>;
  tracker: TurnTracker;
  /** 写入命令那条队上跑一条规划型写入（wikiWrites.runAs） */
  runAs<T>(ctx: HandlerContext, gitMessage: string | null, plan: (p: Planner) => Promise<T>): Promise<T>;
}

function sha(buf: Buffer | string): string {
  return createHash('sha256').update(buf).digest('hex');
}

const hidden = (rel: string) => rel.split('/').some(seg => seg.startsWith('.'));

async function readBytes(root: string, rel: string): Promise<Buffer | null> {
  try {
    const st = await fs.lstat(path.join(root, rel));
    return st.isFile() ? await fs.readFile(path.join(root, rel)) : null;
  } catch {
    return null;
  }
}

/** 盘上 rel 下的全部文件（rel 是文件就是它自己；隐藏项跳过） */
async function diskFiles(root: string, rel: string): Promise<string[]> {
  const abs = path.join(root, rel);
  const st = await fs.lstat(abs).catch(() => null);
  if (!st) return [];
  if (st.isFile()) return [rel];
  if (!st.isDirectory()) return [];
  const out: string[] = [];
  for (const name of await fs.readdir(abs).catch(() => [] as string[])) {
    if (name.startsWith('.')) continue;
    out.push(...(await diskFiles(root, `${rel}/${name}`)));
  }
  return out;
}

/** 用户那句的前 40 个字（提交说明） */
export function promptHead(prompt: string): string {
  const flat = prompt.replace(/\s+/g, ' ').trim();
  const chars = Array.from(flat);
  return chars.length > 40 ? `${chars.slice(0, 40).join('')}…` : flat;
}

const isText = (buf: Buffer) => !buf.includes(0);

export function createCheckpointHandlers(deps: CheckpointDeps): PartialHandlers {
  const { wiki, tracker } = deps;
  const db = deps.repo.db;

  const requireRoot = async (): Promise<string> => {
    await wiki.ready;
    const root = wiki.canonicalRoot ?? wiki.currentRoot;
    if (!root) throw new ApiError('precondition_failed', '还没有设置知识库目录。');
    return root;
  };

  const load = async (id: string): Promise<Row> => {
    const [row] = await db.select<Row[]>(
      'SELECT id, root, prompt, base_commit, files, moves, status, undo_of FROM agent_checkpoints WHERE id = ?',
      [id],
    );
    if (!row) throw new ApiError('not_found', `没有这个检查点：${id}`);
    return row;
  };

  /** 这一轮实际改了的文件：动到的路径展开成文件，去掉和基线一样的 */
  const changedFiles = async (root: string, base: string | null, rels: Iterable<string>): Promise<FileAfter[]> => {
    const files = new Set<string>();
    const direct = new Set<string>();
    for (const rel of rels) {
      if (hidden(rel)) continue;
      direct.add(rel);
      for (const f of await diskFiles(root, rel)) files.add(f);
      if (base) for (const f of await wikiGitListFiles(root, base, rel)) files.add(f);
      files.add(rel);
    }
    const out: FileAfter[] = [];
    for (const rel of [...files].sort()) {
      if (hidden(rel)) continue;
      const st = await fs.lstat(path.join(root, rel)).catch(() => null);
      if (st?.isDirectory()) continue;
      const now = await readBytes(root, rel);
      const before = base ? await wikiGitShow(root, base, rel) : null;
      const after = now === null ? null : sha(now);
      if (after === (before === null ? null : sha(before))) {
        // 不在盘上也不在历史里：点名动过的、被 .gitignore 排除的（删掉的原文）照样记下，撤销时报找不回
        if (!(now === null && before === null && direct.has(rel) && (await wikiGitIgnored(root, rel)))) continue;
      }
      out.push({ rel, after });
    }
    return out;
  };

  const record = async (row: {
    id: string; root: string; sessionId: string | null; prompt: string; base: string | null; commit: string | null;
    files: FileAfter[]; moves: RelMove[]; status: string; undoOf: string | null;
  }) => {
    const now = Date.now();
    await db.execute(
      `INSERT INTO agent_checkpoints (id, root, session_id, prompt, base_commit, commit_sha, files, moves, status, undo_of, created_at, finished_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [row.id, row.root, row.sessionId, row.prompt, row.base, row.commit, JSON.stringify(row.files), JSON.stringify(row.moves),
        row.status, row.undoOf, now, row.status === 'open' ? null : now],
    );
  };

  return {
    'checkpoints.begin': async ({ sessionId, prompt }) => {
      const root = await requireRoot();
      const id = randomUUID();
      // i18n-exception: git 提交信息是数据
      const base = await wikiCommitHead(root, 'wiki: 助手开始这一轮之前的改动');
      tracker.start({ id, root, base });
      await record({ id, root, sessionId: sessionId ?? null, prompt, base, commit: null, files: [], moves: [], status: 'open', undoOf: null });
      return { id, undoable: base !== null };
    },

    'checkpoints.end': async ({ id }) => {
      const turn = tracker.finish(id);
      const row = await load(id);
      if (!turn) {
        // 服务中途重启过：这一轮的记录丢了，撤销不了
        await db.execute("UPDATE agent_checkpoints SET status = 'lost', finished_at = ? WHERE id = ? AND status = 'open'", [Date.now(), id]);
        return { id, commit: null, files: [], moves: [], undoable: false };
      }
      const files = await changedFiles(turn.root, turn.base, turn.rels);
      const prompt = promptHead(row.prompt);
      // i18n-exception: git 提交信息是数据
      const commit = files.length > 0 ? await wikiCommitHead(turn.root, `助手：${prompt || '（空）'}`) : null;
      await db.execute(
        'UPDATE agent_checkpoints SET commit_sha = ?, files = ?, moves = ?, status = ?, finished_at = ? WHERE id = ?',
        [commit, JSON.stringify(files), JSON.stringify(turn.moves), 'done', Date.now(), id],
      );
      return { id, commit, files: files.map(f => f.rel), moves: turn.moves, undoable: turn.base !== null && files.length > 0 };
    },

    'checkpoints.undo': async ({ id, force }, ctx) => {
      const row = await load(id);
      const root = await requireRoot();
      if (row.root !== root) throw new ApiError('precondition_failed', '知识库目录换过了，这一轮的改动撤销不了。');
      // 撤过一次、有文件因为又被改过没动的：用户点名（force）还可以再撤这些
      const again = row.status === 'undone' && (force?.length ?? 0) > 0;
      if (row.status !== 'done' && !again) {
        throw new ApiError('precondition_failed', row.status === 'undone' ? '这一轮已经撤销过了。' : '这一轮还没结束或记录不全，撤销不了。');
      }
      if (!row.base_commit) throw new ApiError('precondition_failed', '这个知识库没有版本历史，撤销不了。');
      const base = row.base_commit;
      const files = JSON.parse(row.files) as FileAfter[];
      const moves = JSON.parse(row.moves) as RelMove[];
      const forced = new Set(force ?? []);
      // 再撤（again）只动点名的文件，前一次撤过的不再碰
      const only = again ? forced : null;
      const exists = async (rel: string) => !!(await fs.lstat(path.join(root, rel)).catch(() => null));

      // 撤销前把现状提交一次：撤销本身的基线（再撤销就回到这里）
      // i18n-exception: git 提交信息是数据
      const preHead = await wikiCommitHead(root, 'wiki: 撤销之前的改动');

      // 挪动反着挪回：现在还在挪到的位置、原位置空着的才挪
      const back: RelMove[] = [];
      for (const move of again ? [] : [...moves].reverse()) {
        if ((await exists(move.to)) && !(await exists(move.from))) back.push({ from: move.to, to: move.from });
      }
      /** 文件现在在哪（被挪回之前） */
      const nowAt = (rel: string): string => {
        let cur = rel;
        for (const m of [...back].reverse()) {
          if (cur === m.to) cur = m.from;
          else if (cur.startsWith(`${m.to}/`)) cur = `${m.from}${cur.slice(m.to.length)}`;
        }
        return cur;
      };
      const underBackSource = (rel: string) => back.some(m => rel === m.from || rel.startsWith(`${m.from}/`));
      const afterOf = new Map(files.map(f => [f.rel, f.after]));

      const restored: string[] = [];
      const conflicts: Array<{ rel: string; reason: 'changed' | 'binary' | 'not_in_history' }> = [];
      const pageOps: Array<{ rel: string; text: string | null }> = [];
      const rawOps: Array<{ rel: string; bytes: Buffer | null }> = [];

      for (const file of files) {
        if (only && !only.has(file.rel)) continue;
        // 挪走那头的文件随挪回回到原位，由原位那条处理
        if (underBackSource(file.rel)) continue;
        const at = nowAt(file.rel);
        const expected = at === file.rel ? file.after : afterOf.get(at) ?? null;
        const current = await readBytes(root, at);
        const currentHash = current === null ? null : sha(current);
        if (currentHash !== expected && !forced.has(file.rel)) {
          conflicts.push({ rel: file.rel, reason: 'changed' });
          continue;
        }
        const before = await wikiGitShow(root, base, file.rel);
        if (before === null && at !== file.rel) {
          // 不进历史的文件被挪走了：挪回就回来了
          restored.push(file.rel);
          continue;
        }
        if (before === null && (await wikiGitIgnored(root, file.rel))) {
          // 原文文件不进历史：删掉的找不回；新放进来的留着（可能已经进了书库）
          conflicts.push({ rel: file.rel, reason: 'not_in_history' });
          continue;
        }
        const target = before === null ? null : before;
        if ((target === null ? null : sha(target)) === currentHash) continue;
        if (file.rel.toLowerCase().endsWith('.md')) {
          if (target !== null && !isText(target)) {
            conflicts.push({ rel: file.rel, reason: 'binary' });
            continue;
          }
          pageOps.push({ rel: file.rel, text: target === null ? null : target.toString('utf8') });
        } else {
          rawOps.push({ rel: file.rel, bytes: target });
        }
        restored.push(file.rel);
      }

      if (back.length === 0 && pageOps.length === 0 && rawOps.length === 0) {
        return { restored: [], conflicts, undoId: null };
      }

      const head = promptHead(row.prompt);
      // i18n-exception: git 提交信息是数据
      const message = row.undo_of ? `重做：${head}` : `撤销：助手：${head}`;
      await deps.runAs(ctx, null, async p => {
        if (back.length > 0) await p.relocate(back);
        for (const op of pageOps) {
          const now = await p.read(op.rel);
          if (op.text === null) {
            if (now !== null) await p.delete(op.rel);
          } else if (now === null) {
            const dir = op.rel.includes('/') ? op.rel.slice(0, op.rel.lastIndexOf('/')) : '';
            if (dir && !p.exists(dir) && !(await exists(dir))) p.mkdir(dir);
            p.create(op.rel, op.text, 'none');
          } else {
            await p.write(op.rel, op.text, 'app');
          }
        }
      });
      // 非页面文件（图片、数据文件）直接写回字节 / 删掉
      for (const op of rawOps) {
        const abs = path.join(root, op.rel);
        noteSelfWrite(abs);
        if (op.bytes === null) await fs.rm(abs, { force: true });
        else {
          await fs.mkdir(path.dirname(abs), { recursive: true });
          if (isText(op.bytes)) await atomicWriteFile(abs, op.bytes.toString('utf8'));
          else await fs.writeFile(abs, op.bytes);
        }
      }
      if (rawOps.length > 0) await wiki.applyWrite(rawOps.map(op => op.rel), { origin: ctx.origin, requestId: ctx.requestId ?? null, entries: rawOps.map(op => op.rel) });

      // 撤销本身记成一个检查点：基线是撤销前那次提交，文件是这次恢复的（含挪回的两头）
      const touched = new Set<string>([...restored, ...back.flatMap(m => [m.from, m.to])]);
      const undoFiles = await changedFiles(root, preHead, touched);
      const commit = await wikiCommitHead(root, message);
      const undoId = randomUUID();
      await record({
        id: undoId, root, sessionId: null, prompt: row.prompt, base: preHead, commit, files: undoFiles, moves: back,
        status: 'done', undoOf: id,
      });
      await db.execute("UPDATE agent_checkpoints SET status = 'undone' WHERE id = ?", [id]);
      // 撤销的撤销：原来那一轮又回来了
      if (row.undo_of) await db.execute("UPDATE agent_checkpoints SET status = 'done' WHERE id = ? AND status = 'undone'", [row.undo_of]);
      return { restored: [...new Set([...restored, ...back.map(m => m.to)])], conflicts, undoId };
    },
  };
}
