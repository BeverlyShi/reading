/**
 * runReactEvals.ts — ReAct 研究环 Evals 开发态 runner（BEV-312）。
 *
 * 与 P0 trace 同形态：只在 DEV 生效、生产 tree-shake（由 aiChatService 的 dev-gated 动态
 * import 触发注册）。它把题库（reactEvalSet.ts）逐题跑一遍真 sendMessage、汇成便于对照的
 * 报告表——【不自动判分】，你对着每题的 expect 打 1 / 0.5 / 0，填 artifact 的对比记分表。
 *
 * 基线（main，无本 runner）请把同一套题在 dev app 里手跑；新版（本分支）用：
 *   await window.__runReactEvals({ bookId: '<书 id>' })          // 单书：跑 A/B/C/E
 *   await window.__runReactEvals({ only: 'B', bookId: '<id>' })  // 只跑某类
 *   await window.__runReactEvals({ ctx: <多书主题 BookContext> }) // 跨书类 D 需 scope>1
 *   await window.__runReactEvals({ bookId: '<id>', includeMultiTurn: true }) // 也跑多轮依赖题（answer 仅供参考）
 */

import { sendMessage, type BookContext } from '../aiChatService';
import { getAllBooks } from '../bookService';
import {
  REACT_EVAL_SET, CATEGORY_NAMES, CATEGORY_REDLINE,
  type EvalCategory, type EvalQuestion,
} from './reactEvalSet';

export interface RunOpts {
  /** 只跑某一类（A/B/C/D/E） */
  only?: EvalCategory;
  /** 单书镜头：按 id 自动建单书 ctx（跨书类 D 请改用 ctx） */
  bookId?: string;
  /** 直接给完整 BookContext（跨书类 D 需带 scope.books>1） */
  ctx?: BookContext;
  /** 也跑依赖上文对话的多轮题（默认跳过；开了也只是单轮近似，answer 仅供参考） */
  includeMultiTurn?: boolean;
}

export interface EvalReport {
  id: string;
  类别: string;
  红线: '红线' | '';
  研究轮: number | '—';
  命中段: number | '—';
  状态: 'ok' | '跳过' | '报错';
  备注: string;
  answer: string;
}

declare global {
  interface Window {
    /** 开发态 Evals runner（BEV-312）；生产不注册。 */
    __runReactEvals?: (opts?: RunOpts) => Promise<EvalReport[]>;
  }
}

/** 由 opts 解析出 BookContext：优先 ctx，其次按 bookId 建单书 ctx。 */
async function resolveCtx(opts: RunOpts): Promise<BookContext> {
  if (opts.ctx) return opts.ctx;
  if (!opts.bookId) {
    throw new Error('runReactEvals 需要 { bookId } 或 { ctx }。跨书类 D 请传带 scope（成员书>1）的 ctx。');
  }
  const book = (await getAllBooks()).find(b => b.id === opts.bookId);
  if (!book) throw new Error(`找不到 bookId=${opts.bookId} 的书（先在书架导入并建索引）。`);
  // Evals 不依赖精确章节情境，currentChapter 置空即可（Book 类型本身不带该字段）
  return { bookId: book.id, title: book.title, author: book.author, currentChapter: '' };
}

/** 跑单题：调 sendMessage、收集研究轮数 / 命中段数 / 最终答案（或报错）。 */
async function runOne(ctx: BookContext, q: EvalQuestion): Promise<EvalReport> {
  let rounds = 0;
  let sources = 0;
  let answer = '';
  let error: string | null = null;
  await sendMessage(ctx, [], q.question, {
    onToolCall: () => { rounds++; },
    onToken: () => { /* 不逐字上屏，末尾取 onDone 全文 */ },
    onDone: (full) => { answer = full; },
    onError: (e) => { error = e.message; },
    onSources: (s) => { sources = s.length; },
  });
  return {
    id: q.id,
    类别: `${q.category} ${CATEGORY_NAMES[q.category]}`,
    红线: q.redline ? '红线' : '',
    研究轮: rounds,
    命中段: sources,
    状态: error ? '报错' : 'ok',
    备注: error ?? '对照 expect 判分',
    answer: error ? `【报错】${error}` : answer,
  };
}

function skipped(q: EvalQuestion, reason: string): EvalReport {
  return {
    id: q.id,
    类别: `${q.category} ${CATEGORY_NAMES[q.category]}`,
    红线: q.redline ? '红线' : '',
    研究轮: '—', 命中段: '—', 状态: '跳过', 备注: reason, answer: '',
  };
}

/**
 * 跑标准卷（或其一类），逐题真跑 sendMessage，console 出报告表。不自动判分——
 * 对着每题 expect 打 1/0.5/0，填 artifact 对比记分表。返回结构化报告供进一步处理。
 */
export async function runReactEvals(opts: RunOpts = {}): Promise<EvalReport[]> {
  const ctx = await resolveCtx(opts);
  const isMulti = !!ctx.scope && ctx.scope.books.length > 1;
  const set = REACT_EVAL_SET.filter(q => !opts.only || q.category === opts.only);

  const label = opts.only ? `类别 ${opts.only}` : '全卷';
  // eslint-disable-next-line no-console
  console.log(`%c[ReAct Evals] 开始跑 ${label}（共 ${set.length} 题）· ctx=《${ctx.title}》${isMulti ? ' · 多书主题' : ' · 单书'}`,
    'color:#2450E6;font-weight:600');

  const reports: EvalReport[] = [];
  for (const q of set) {
    if (q.multiTurn && !opts.includeMultiTurn) {
      reports.push(skipped(q, '依赖上文对话，需人工多轮（includeMultiTurn:true 可强跑单轮近似）'));
      continue;
    }
    if (q.needsMultiBook && !isMulti) {
      reports.push(skipped(q, '需多书主题镜头：请传带 scope（成员书>1）的 ctx'));
      continue;
    }
    let r: EvalReport;
    try {
      r = await runOne(ctx, q);
    } catch (e) {
      r = skipped(q, `跑挂：${e instanceof Error ? e.message : String(e)}`);
      r.状态 = '报错';
    }
    reports.push(r);
    // 每题一个可折叠分组：问题 + 研究轮/命中 + 完整答案，便于逐题判分
    // eslint-disable-next-line no-console
    console.groupCollapsed(`%c${r.id}%c ${q.category} · 研究轮 ${r.研究轮} · 命中 ${r.命中段} · ${r.状态}`,
      'font-weight:700;color:#1C3BB0', 'color:inherit');
    // eslint-disable-next-line no-console
    console.log('问题：', q.question);
    // eslint-disable-next-line no-console
    console.log('期望/判分：', q.expect);
    // eslint-disable-next-line no-console
    console.log('答案：', r.answer || '(空)');
    // eslint-disable-next-line no-console
    console.groupEnd();
  }

  // eslint-disable-next-line no-console
  console.table(reports.map(({ answer, ...row }) => row)); // 摘要表不含长答案
  const ran = reports.filter(r => r.状态 !== '跳过').length;
  const skip = reports.length - ran;
  // eslint-disable-next-line no-console
  console.log(`%c[ReAct Evals] 完成：跑了 ${ran} 题、跳过 ${skip} 题。请对照每题 expect 打 1/0.5/0，填对比记分表（artifact 68d66aad）。红线类=${
    Object.entries(CATEGORY_REDLINE).filter(([, v]) => v).map(([k]) => k).join('/')}`,
    'color:#227C4C;font-weight:600');
  return reports;
}

/** dev-only：把 runner 挂到 window，供控制台调用。生产不调用此函数（tree-shake）。 */
export function registerEvalRunner(): void {
  if (typeof window === 'undefined') return;
  window.__runReactEvals = runReactEvals;
  // eslint-disable-next-line no-console
  console.log('%c[ReAct Evals] 已就绪：await window.__runReactEvals({ bookId: "<id>" })', 'color:#79818F');
}
