/**
 * wikiExternalChanges — 界面这一侧的外部改动收尾（主题即文件夹 · 批 3；架构 v2 · W2 起写盘与库的那几步在服务里做）
 *
 * 认改动（planExternalChanges）在 core（@reading/core/wikiWrite/externalChanges），服务的 files.reconcile 与这里共用。
 * 盘与库的收尾（改键、原文位置、改链接、主题改名 / 删 / 收养、主题介绍状态同步、git 提交）由服务在一个事务里做完
 * （files.reconcile，见 core/service/node/externalReconcile.ts），界面只做自己那份：按 rel 记的界面状态改键、刷新树、
 * 通知开着的页重读、导入新放进来的原文、提示文件不见了。
 */

import type { ResultOf, ServiceOps } from '@reading/core/api';

export * from '@reading/core/wikiWrite/externalChanges';

// ── 界面那份收尾 ─────────────────────────────────────────────────────────────

/** 服务对账（files.reconcile）的结果 */
export type ReconcileResult = ResultOf<ServiceOps, 'files.reconcile'>;

export interface UiApplyPorts {
  /** 界面自己按 rel 记的（固定的主题、存下的标签、最近、开着的标签与导航）换键；状态、原文位置服务已经改好 */
  rekey: (moves: ReconcileResult['moves']) => Promise<void>;
  /** 删掉的：界面自己记的摘掉（固定的主题、标签、最近） */
  forget: (rels: string[]) => Promise<void>;
  /** 原文位置变了（挪动、文件不见了）：书库重读 */
  reloadBooks: () => Promise<void>;
  refreshTree: () => Promise<void>;
  /** 只重读这一页（服务的监听早已按页跟上；收尾改写过的页「立刻」对一遍，不等防抖） */
  refreshPage: (rel: string) => Promise<void>;
  /** 开着这一页的编辑器重读磁盘（手上有没落盘的改动时由编辑器挂出提示，不静默覆盖） */
  noteExternalWrite: (rel: string) => void;
  /** 原件已在 wiki 里的原文导入（不再复制） */
  importInPlace: (rel: string) => Promise<void>;
  /** 提示一次：这几本书的文件不见了 */
  notifyMissing: (titles: string[]) => void;
}

async function guarded(what: string, run: () => unknown): Promise<void> {
  try {
    await run();
  } catch (e) {
    console.warn(`[wikiExternalChanges] ${what} failed, skipped:`, e);
  }
}

/** 按服务对账的结果做界面那份。每一步失败只记警告，不拦后面的 */
export async function applyReconcileResult(result: ReconcileResult, ports: UiApplyPorts): Promise<void> {
  if (result.moves.length > 0) await guarded('rekey', () => ports.rekey(result.moves));
  if (result.removed.length > 0) await guarded('forget removed', () => ports.forget(result.removed));
  if (result.moves.length > 0 || result.removed.length > 0 || result.missingBooks.length > 0) {
    await guarded('reload books', () => ports.reloadBooks());
  }

  const touched = new Set([...result.modifiedPages, ...result.rewritten]);
  if (result.structural) await guarded('refresh tree', () => ports.refreshTree());
  else for (const rel of touched) await guarded('refresh page', () => ports.refreshPage(rel));
  for (const rel of touched) ports.noteExternalWrite(rel);

  for (const rel of result.imports) await guarded(`import ${rel}`, () => ports.importInPlace(rel));
  if (result.missingBooks.length > 0) ports.notifyMissing(result.missingBooks.map(book => book.title));
}
