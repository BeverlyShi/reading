/**
 * 规划器：一条写入命令在规划期间的「当前状态」与攒下的操作。挪动、改写、建、删都先记在这里，
 * 后面的步骤看到的是前面步骤之后的样子（同一页先改路径引用、再改名字链接，第二次读到的是第一次改完的内容），
 * 最后 build() 排成执行器认的顺序：
 *
 *   1. 结构：建文件夹、挪动、新建、删除（按规划顺序）；
 *   2. SQL：wiki_page_state 跟着挪动改键（按挪动顺序合成一份映射）、原文位置换前缀 / 置空、新建页的归属语句、其他行；
 *   3. 改写：每页一次，落在它最终的位置，before 是盘上原本的全文（撞写防护按它比），归属语句跟着这一页；
 *   提交点 ——
 *   4. 收尾：删整个文件夹、删原文文件、删书、删主题分组行、左栏顺序、地图坐标、git 提交。
 *
 * 口径与界面 src/services/wiki/relocate.ts、src/services/sources/{bookFolders,bookRefs}.ts 一致（那边在界面里
 * 直接动盘的流程，搬进服务后改成先规划、经意图日志执行）。
 */
import type { WikiIndex } from '../wikiIndex/build.js';
import { excerptRelForSource } from '../wikiIndex/layout.js';
import { rewritePathRefsInText } from './linkRewrite.js';
import { fail, isSourceSnapshotText, type WriteLang } from './messages.js';
import {
  aiEditStatements,
  appRewriteStatements,
  clearBookLocationStatements,
  moveStateStatements,
  rekeyBookLocationStatements,
  restoreStateStatements,
  userEditStatements,
  type PageStateRow,
  type RelMove,
  type TxnStatement,
  type WikiOp,
  type WikiTxn,
} from './txn.js';

/** 规划要的书库字段 */
export interface PlanBook {
  id: string;
  title: string;
  relPath: string | null;
  format: string;
}

/** 文件树的一项（wikiListTree：文件夹与 .md，原生主题映射成 `主题.md`） */
export interface PlanTreeEntry {
  relPath: string;
  name: string;
  isDir: boolean;
}

export interface PlanContext {
  /** settings 里原样的 wiki 根 */
  root: string;
  lang: WriteLang;
  /** 这个根已迁到「主题即文件夹」 */
  layoutV2: boolean;
  /** 规划开始时的索引（服务里那份） */
  index: WikiIndex;
  tree: ReadonlyArray<PlanTreeEntry>;
  books: ReadonlyArray<PlanBook>;
  /** 这个根的 wiki_page_state 全部行 */
  stateRows: ReadonlyArray<PageStateRow>;
  /** 读盘上一个文件（规划开始时的样子）；不存在返回 null */
  read(rel: string): Promise<string | null>;
  /**
   * 谁在写：user = 用户在 app 里（记人工编辑、推审查快照）；ai = 助手 / 本地 MCP / 中转（记 AI 编辑，审查快照不动）。
   * 只决定「新写的正文」记给谁；改链接这类 app 替用户做的改写各流程按界面原口径记
   */
  who: 'user' | 'ai';
}

/** 一页改写的归属：user / ai 按写入者记；app = app 替用户改链接（标位不动，只推指纹与快照） */
export type WriteKind = 'user' | 'ai' | 'app';

interface PendingWrite {
  /** 盘上原本的全文（在原来的位置）；null = 这个文件本来不存在（由本事务新建） */
  disk: string | null;
  /** 规划开始时它在哪（state 行按它找） */
  origin: string;
  after: string;
  kind: WriteKind;
  /** app 改写对审查快照做的同一变换（按顺序） */
  transforms: Array<(text: string) => string>;
  soft: boolean;
}

type StructOp = Extract<WikiOp, { op: 'mkdir' | 'move' | 'create' | 'delete' }>;

function dirOf(rel: string): string {
  const at = rel.lastIndexOf('/');
  return at === -1 ? '' : rel.slice(0, at);
}

/** rel 按一串挪动依次换位置（后面的挪动作用在前面挪完的结果上） */
export function applyMovesInOrder(rel: string, moves: ReadonlyArray<RelMove>): string {
  let cur = rel;
  for (const { from, to } of moves) {
    if (cur === from) cur = to;
    else if (cur.startsWith(`${from}/`)) cur = `${to}${cur.slice(from.length)}`;
  }
  return cur;
}

export class Planner {
  readonly ctx: PlanContext;
  private struct: StructOp[] = [];
  private writes = new Map<string, PendingWrite>();
  private sql: TxnStatement[] = [];
  private sqlUndo: TxnStatement[] = [];
  private finish: WikiOp[] = [];
  private moveList: RelMove[] = [];
  private removedList: string[] = [];
  /** 本事务新建的文件：当前位置 → 内容 */
  private created = new Map<string, { content: string; kind: WriteKind }>();
  /** 本事务删掉的文件（当前位置） */
  private deleted = new Set<string>();
  /** 已占用的位置（小写）：文件树 + 原文位置，规划中挪进来 / 新建的也算 */
  readonly taken: Set<string>;
  /** 书的当前位置（规划中挪动后跟着变） */
  readonly bookRel = new Map<string, string>();
  /** 替身：当前位置 → 书 id */
  readonly refs = new Map<string, string>();

  constructor(ctx: PlanContext) {
    this.ctx = ctx;
    this.taken = new Set([
      ...ctx.tree.map(entry => entry.relPath.toLowerCase()),
      ...ctx.books.flatMap(book => (book.relPath ? [book.relPath.toLowerCase()] : [])),
    ]);
    for (const book of ctx.books) if (book.relPath) this.bookRel.set(book.id, book.relPath);
    for (const [rel, bookId] of ctx.index.sourceRefs ?? []) this.refs.set(rel, bookId);
  }

  get root(): string {
    return this.ctx.root;
  }

  /** 一个规划开始时的 rel 现在在哪 */
  current(rel: string): string {
    return applyMovesInOrder(rel, this.moveList);
  }

  /** 已知的文件 rel（规划开始时：索引里的页面 + 文件树上的文件） */
  knownRels(): string[] {
    return [...new Set([...this.ctx.index.byRel.keys(), ...this.ctx.tree.filter(entry => !entry.isDir).map(entry => entry.relPath)])];
  }

  /** 读当前位置上的内容（规划里改过的就是改过的样子）；不存在 null */
  async read(rel: string): Promise<string | null> {
    if (this.deleted.has(rel)) return null;
    const created = this.created.get(rel);
    if (created) return created.content;
    const pending = this.writes.get(rel);
    if (pending) return pending.after;
    const origin = this.originOf(rel);
    return origin === null ? null : this.ctx.read(origin);
  }

  /** 当前位置 → 规划开始时的位置（新建的没有） */
  private originOf(rel: string): string | null {
    if (this.created.has(rel)) return null;
    let cur = rel;
    for (let i = this.moveList.length - 1; i >= 0; i--) {
      const { from, to } = this.moveList[i];
      if (cur === to) cur = from;
      else if (cur.startsWith(`${to}/`)) cur = `${from}${cur.slice(to.length)}`;
    }
    return cur;
  }

  // ── 结构 ───────────────────────────────────────────────────────────────

  mkdir(rel: string, keep = false): void {
    if (!rel) return;
    this.struct.push({ op: 'mkdir', rel, ...(keep ? { keep: true } : {}) });
    this.taken.add(rel.toLowerCase());
  }

  /** 新建一个文件（kind 决定归属；none = 不记，例如替身、主题介绍） */
  create(rel: string, content: string, kind: WriteKind | 'none' = 'none'): void {
    this.struct.push({ op: 'create', rel, content });
    this.created.set(rel, { content, kind: kind === 'none' ? 'app' : kind });
    if (kind === 'none') this.noAttribution.add(rel);
    this.deleted.delete(rel);
    this.taken.add(rel.toLowerCase());
  }

  private noAttribution = new Set<string>();

  /** 删一个 .md 文件（页面、替身）。content 不给就按当前内容 */
  async delete(rel: string): Promise<string | null> {
    const content = await this.read(rel);
    if (content === null) return null;
    this.writes.delete(rel);
    if (this.created.has(rel)) {
      // 本事务新建又删：两步抵消
      this.created.delete(rel);
      this.struct = this.struct.filter(op => !(op.op === 'create' && op.rel === rel));
    } else {
      // 删的是盘上原本的内容（之前规划的改写作废）
      const origin = this.originOf(rel);
      const disk = origin === null ? content : (await this.ctx.read(origin)) ?? content;
      this.struct.push({ op: 'delete', rel, content: disk });
    }
    this.deleted.add(rel);
    this.taken.delete(rel.toLowerCase());
    if (this.refs.has(rel)) this.refs.delete(rel);
    return content;
  }

  /**
   * 一次挪动（文件或文件夹）：盘上挪，之后规划里的 rel 都按新位置算。
   * onDisk = 盘上已经挪好了（外部改动对账，见 externalReconcile.ts）：不再出挪动这一步，只让后面的规划按新位置算
   */
  move(from: string, to: string, opts: { onDisk?: boolean } = {}): void {
    if (!from || !to || from === to) return;
    if (!opts.onDisk) this.struct.push({ op: 'move', from, to });
    this.moveList.push({ from, to });
    const rekey = <V>(map: Map<string, V>) => {
      for (const [rel, value] of [...map]) {
        const next = applyMovesInOrder(rel, [{ from, to }]);
        if (next !== rel) {
          map.delete(rel);
          map.set(next, value);
        }
      }
    };
    rekey(this.writes);
    rekey(this.created);
    rekey(this.refs);
    for (const [id, rel] of this.bookRel) this.bookRel.set(id, applyMovesInOrder(rel, [{ from, to }]));
    this.taken.delete(from.toLowerCase());
    this.taken.add(to.toLowerCase());
  }

  // ── 改写 ───────────────────────────────────────────────────────────────

  /**
   * 改写当前位置上的一页。kind = 这次改写记给谁；app 改写给 transform（审查快照过同一变换）。
   * soft = 盘上内容在规划之后被别人改了就跳过这页（改链接这类顺手的改写），否则整个事务失败（撞写）。
   */
  async write(rel: string, after: string, kind: WriteKind, opts: { transform?: (text: string) => string; soft?: boolean } = {}): Promise<boolean> {
    const before = await this.read(rel);
    if (before === after) return false;
    // AI 不改原文快照（规范 r:08）：整条命令失败，文字给模型看
    if (kind === 'ai' && !this.created.has(rel) && isSourceSnapshotText(rel, before)) fail(this.ctx.lang, 'aiSourceWrite', { rel });
    const created = this.created.get(rel);
    if (created) {
      created.content = after;
      for (const op of this.struct) if (op.op === 'create' && op.rel === rel) op.content = after;
      if (kind !== 'app') created.kind = kind;
      return true;
    }
    const pending = this.writes.get(rel);
    if (pending) {
      pending.after = after;
      pending.kind = mergeKind(pending.kind, kind);
      if (opts.transform) pending.transforms.push(opts.transform);
      pending.soft = pending.soft && !!opts.soft;
      return true;
    }
    const origin = this.originOf(rel);
    const disk = origin === null ? null : await this.ctx.read(origin);
    this.writes.set(rel, {
      disk,
      origin: origin ?? rel,
      after,
      kind,
      transforms: opts.transform ? [opts.transform] : [],
      soft: !!opts.soft,
    });
    if (disk === null) this.taken.add(rel.toLowerCase());
    return true;
  }

  /** 加 SQL（反向语句可选：撤销时跑） */
  addSql(statements: TxnStatement[], undo: TxnStatement[] = []): void {
    this.sql.push(...statements);
    this.sqlUndo.unshift(...undo);
  }

  addFinish(op: WikiOp): void {
    this.finish.push(op);
  }

  // ── 按 rel 记的状态 ────────────────────────────────────────────────────

  /**
   * 挪文件 / 文件夹（relocate 的规划版）：原文旁边的摘录页一并挪；按 rel 记的状态（编辑者与审查快照、原文位置、
   * 左栏顺序、地图坐标）跟着改；别的页正文里写死路径指向被挪的页的引用改成新路径（app 改写，不算谁编辑）。
   * 返回实际规划的挪动（含摘录页）。
   * onDisk = 盘上已经挪好了（外部改动对账）：不出挪动这一步、摘录页不跟着挪（外面挪的就是外面那样），其余收尾照做；
   * 这时 ctx.read 要按挪动之后的位置读（调用方包好）。
   */
  async relocate(moves: ReadonlyArray<RelMove>, opts: { onDisk?: boolean } = {}): Promise<RelMove[]> {
    const index = this.ctx.index;
    const sources = new Set<string>([
      ...[...this.bookRel.values()],
      ...(index.sourceSnapshots?.keys() ?? []),
    ].map(rel => this.current(rel)));
    const known = new Set(this.knownRels().map(rel => this.current(rel)));
    const all: RelMove[] = moves.filter(move => move.from && move.to && move.from !== move.to);
    for (const move of opts.onDisk ? [] : [...all]) {
      if (!sources.has(move.from)) continue;
      const from = excerptRelForSource(move.from);
      if (!known.has(from) || all.some(item => item.from === from)) continue;
      all.push({ from, to: excerptRelForSource(move.to) });
    }
    if (all.length === 0) return [];
    // 动手前记下：被挪的页（规划开始时的 rel）→ 挪到哪
    const before = this.moveList.length;
    for (const move of all) this.move(move.from, move.to, opts);
    const added = this.moveList.slice(before);
    // 写死路径的引用：谁引了被挪的页，按规划开始时的索引反链找
    const pairs: RelMove[] = [];
    for (const rel of index.byRel.keys()) {
      const was = applyMovesInOrder(rel, this.moveList.slice(0, before));
      const now = applyMovesInOrder(was, added);
      if (now !== was) pairs.push({ from: was, to: now });
    }
    const referrers = new Map<string, RelMove[]>();
    for (const pair of pairs) {
      const originRel = this.originOf(pair.to) ?? pair.to;
      for (const rel of index.backlinks.get(originRel) ?? []) {
        const list = referrers.get(rel);
        if (list) list.push(pair);
        else referrers.set(rel, [pair]);
      }
    }
    for (const [rel, targets] of referrers) {
      const actual = this.current(rel);
      const text = await this.read(actual);
      if (text === null) continue;
      const apply = (input: string) => targets.reduce((acc, pair) => rewritePathRefsInText(acc, pair.from, pair.to), input);
      await this.write(actual, apply(text), 'app', { transform: apply, soft: true });
    }
    this.finish.push({ op: 'treeOrder', moves: all, removed: [] }, { op: 'mapRemap', moves: all, removed: [] });
    return all;
  }

  /** 删掉之后的清理（relocateRemoved 的规划版）：落在里面的原文位置置空、左栏顺序与地图里摘掉 */
  removed(rels: readonly string[]): void {
    const gone = rels.filter(Boolean);
    if (gone.length === 0) return;
    this.removedList.push(...gone);
    const isGone = (rel: string) => gone.some(g => rel === g || rel.startsWith(`${g}/`));
    const undo: TxnStatement[] = [];
    for (const [id, rel] of this.bookRel) {
      if (!isGone(rel)) continue;
      undo.push({ sql: 'UPDATE books SET rel_path = ? WHERE id = ?', params: [rel, id] });
      this.bookRel.delete(id);
    }
    // 位置置空放在挪动改键之后（build 里排序），这里先记下
    this.clearRels.push(...gone);
    this.clearUndo.push(...undo);
    this.finish.push({ op: 'treeOrder', moves: [], removed: gone }, { op: 'mapRemap', moves: [], removed: gone });
  }

  private clearRels: string[] = [];
  private clearUndo: TxnStatement[] = [];

  // ── 出事务 ─────────────────────────────────────────────────────────────

  async build(message: string | null): Promise<WikiTxn> {
    const root = this.ctx.root;
    const ops: WikiOp[] = [...this.struct];
    const writeOps: WikiOp[] = [];
    const stateRows = new Map(this.ctx.stateRows.map(row => [row.rel, row]));
    const stateStatements: TxnStatement[] = [];
    for (const [rel, w] of this.writes) {
      if (this.deleted.has(rel)) continue;
      let state: TxnStatement[] = [];
      if (w.kind === 'user') state = await userEditStatements(root, rel, w.after);
      else if (w.kind === 'ai') state = await aiEditStatements(root, rel, w.after);
      else if (w.disk !== null) {
        const row = stateRows.get(w.origin);
        const transforms = w.transforms;
        state = await appRewriteStatements(root, row ? { ...row, rel } : undefined, { before: w.disk, after: w.after },
          snapshot => transforms.reduce((acc, fn) => fn(acc), snapshot));
      }
      const stateUndo = state.length ? restoreStateStatements(root, rel, stateRows.get(w.origin)) : [];
      writeOps.push({
        op: 'write', rel, before: w.disk, after: w.after,
        ...(w.soft ? { soft: true } : {}),
        ...(state.length ? { state, stateUndo } : {}),
      });
    }
    for (const [rel, c] of this.created) {
      if (this.noAttribution.has(rel)) continue;
      if (c.kind === 'user') stateStatements.push(...await userEditStatements(root, rel, c.content));
      else if (c.kind === 'ai') stateStatements.push(...await aiEditStatements(root, rel, c.content));
    }
    // SQL：编辑者行跟着挪动改键（按挪动顺序合成）、原文位置换前缀，之后置空删掉的、各页归属、其他
    const composite: RelMove[] = [];
    for (const row of this.ctx.stateRows) {
      const to = applyMovesInOrder(row.rel, this.moveList);
      if (to !== row.rel) composite.push({ from: row.rel, to });
    }
    const stateMove = moveStateStatements(root, this.ctx.stateRows, composite);
    const books = rekeyBookLocationStatements(this.moveList, root);
    const booksUndo = rekeyBookLocationStatements([...this.moveList].reverse().map(m => ({ from: m.to, to: m.from })), root);
    const statements = [
      ...stateMove.statements,
      ...books,
      ...clearBookLocationStatements(this.clearRels),
      ...stateStatements,
      ...this.sql,
    ];
    const undo = [...this.sqlUndo, ...this.clearUndo, ...booksUndo, ...stateMove.undo];
    // SQL 排在改写之前：页面挪了又改写时，先把它的行挪到新位置，改写的归属语句再落在新位置上（反过来挪行会盖掉新指纹）
    if (statements.length > 0) ops.push({ op: 'sql', statements, ...(undo.length ? { undo } : {}) });
    ops.push(...writeOps);
    const finish = [...this.finish];
    if (message && (ops.length > 0 || finish.some(op => op.op !== 'treeOrder' && op.op !== 'mapRemap'))) {
      finish.push({ op: 'gitCommit', message });
    }
    return { root, ops, finish: mergeFinish(finish), moves: [...this.moveList], removed: [...new Set(this.removedList)] };
  }

  /** 当前位置上有没有东西（规划里的结构变化算进去；文件夹按树） */
  exists(rel: string): boolean {
    return this.taken.has(rel.toLowerCase());
  }

  /** 规划中所在的文件夹 */
  static dirOf = dirOf;
}

function mergeKind(a: WriteKind, b: WriteKind): WriteKind {
  if (a === 'user' || b === 'user') return 'user';
  if (a === 'ai' || b === 'ai') return 'ai';
  return 'app';
}

/** 收尾里的左栏顺序与地图改写合成一条（按出现顺序：先挪后删） */
function mergeFinish(finish: WikiOp[]): WikiOp[] {
  const order: { moves: RelMove[]; removed: string[] } = { moves: [], removed: [] };
  const map: { moves: RelMove[]; removed: string[] } = { moves: [], removed: [] };
  const rest: WikiOp[] = [];
  for (const op of finish) {
    if (op.op === 'treeOrder') { order.moves.push(...op.moves); order.removed.push(...op.removed); }
    else if (op.op === 'mapRemap') { map.moves.push(...op.moves); map.removed.push(...op.removed); }
    else rest.push(op);
  }
  const commits = rest.filter(op => op.op === 'gitCommit');
  const others = rest.filter(op => op.op !== 'gitCommit');
  return [
    ...others,
    ...(order.moves.length || order.removed.length ? [{ op: 'treeOrder' as const, ...order }] : []),
    ...(map.moves.length || map.removed.length ? [{ op: 'mapRemap' as const, ...map }] : []),
    ...commits.slice(-1),
  ];
}
