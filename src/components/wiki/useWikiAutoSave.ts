/**
 * useWikiAutoSave — 无模式编辑的自动保存（wiki 编辑器 · 批 3）
 *
 * 去掉「编辑/保存」两个按钮之后，落盘与提交都得自己找时机。这里把两件事分开：
 * ① 停笔 800ms 落盘（`commit:false`），敲字期间也不会丢内容；
 * ② 落盘后再静置 6s 才 git 提交，一次连续写作因此只留一个提交，而不是每秒一个。
 * 换页面、窗口失焦、组件卸载都会 flush：先把欠着的盘落了，再把欠着的提交补上。
 * `paused` 只压住闹钟不压住记账——暂缓期间的内容照样记在 pendingWrite 里，flush 写得出去。
 *
 * 待落盘/待提交都记在 ref 里，且带着当时的 root+rel——换页面时 flush 的是**上一页**，
 * 拿当前 props 会把上一页的正文写进新页面。
 *
 * 文件要被删掉时（新建文档的撤销），先 discardWikiWrites：各实例手里欠着的这一页作废、以后也不再写它，
 * 已经发出去的写盘等它落完再删——否则关标签时的卸载 flush 会把刚删的文件重新写出来。
 * 「不再写」只管实例当前停着的那一页：实例换到某一页时，先撤掉它对这一页的作废——接手的是这一页现在的样子（比如同名重建），
 * 之前那次作废针对的是旧文件。
 * 文件没删、只是被应用整份改写（删掉研究笔记）时，写完再 resumeWikiWrites，打开中的实例之后照常保存。
 * 写盘前还可以过一道调用方给的 guard：主题用它挡「研究笔记已删、旧正文迟到写回」。
 *
 * 撞写防护（任务 14a）：落盘走知识库服务的 pages.write，带着「写之前盘上那一版」（基线）的指纹；助手或外部编辑器
 * 在这期间改过这一页，服务拒绝这次写，这里转成 noteExternalWrite——编辑器挂出撞写提示条、暂停自动保存，用户选
 * 「载入磁盘版本」就作废这一笔，选「保留我的」（forceNextWikiWrite）下一次落盘明知覆盖。编辑者归属与停笔提交由服务记。
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { markUserEdit } from '@/services/wiki/pageAttribution';
import { commitWiki, writeFile } from '@/services/wiki/wikiService';
import { useWikiStore } from '@/stores/wikiStore';

/** 停笔多久落盘 */
const WRITE_DELAY_MS = 800;
/** 落盘后再静置多久提交一次 git */
const COMMIT_IDLE_MS = 6000;

export type WikiSaveState = 'saved' | 'pending' | 'saving' | 'error';

interface PendingWrite {
  root: string;
  rel: string;
  text: string;
  /** 记下这一笔时编辑器知道的盘上那一版（撞写防护按它比）；不知道就不比 */
  base?: string;
}

const writeKey = (root: string, rel: string) => `${root}\u0000${rel}`;

/** 各实例的「作废这一页」回调；实例卸载后仍可能有写盘在路上，那部分记在 inflightWrites 里 */
const discarders = new Set<(key: string) => void>();
/** 各实例的「恢复写这一页」回调 */
const resumers = new Set<(key: string) => void>();
/** 撞写后用户选了「保留我的」：这些页下一次落盘明知覆盖 */
const forcedWrites = new Set<string>();
const inflightWrites = new Map<string, Set<Promise<void>>>();

/**
 * 作废某一页所有欠着的自动保存：待落盘的丢掉，之后这些实例也不再写它（直到换到这一页）；已经在写的等它写完。
 * resolve 之后再删文件，就不会有保存把文件重新写出来。
 */
export async function discardWikiWrites(root: string, rel: string): Promise<void> {
  const key = writeKey(root, rel);
  for (const discard of discarders) discard(key);
  for (let pending = inflightWrites.get(key); pending?.size; pending = inflightWrites.get(key)) {
    await Promise.allSettled([...pending]);
  }
}

/** 撞写提示条里选了「保留我的」：这一页下一次落盘不比指纹，直接覆盖盘上那一版 */
export function forceNextWikiWrite(root: string, rel: string): void {
  forcedWrites.add(writeKey(root, rel));
}

/** 撤掉 discardWikiWrites 的「以后不再写」：这一页还在，只是应用刚整份改写过它 */
export function resumeWikiWrites(root: string, rel: string): void {
  const key = writeKey(root, rel);
  for (const resume of resumers) resume(key);
}

export function useWikiAutoSave({ root, rel, text, baseline, enabled, paused, onSaved, guard, pull }: {
  root: string | null;
  rel: string;
  /** 当前该落盘的整份文件内容（页头+正文+文末空白） */
  text: string;
  /** 磁盘上已知的那一版；与 text 相同就没事可做 */
  baseline: string;
  /** 关掉时一切不动（读取中、出错、有待审查改动） */
  enabled: boolean;
  /**
   * 暂缓落盘（`[[` 补全菜单开着这种时刻），但内容照记——
   * flush 仍会把它写出去，所以暂缓不等于丢改动。
   */
  paused?: boolean;
  /** 落盘成功后把新基线交回外层，dirty 随之归零 */
  onSaved: (text: string) => void;
  /** 写盘前最后一道关：返回 false 就不写这一版、状态回到已保存（基线由调用方自己换） */
  guard?: (job: PendingWrite) => Promise<boolean>;
  /**
   * flush 前向调用方要一份比 text 更新的全文（编辑器自治：停笔同步之前，最新内容只在编辑器里）。
   * 带着当时的 root+rel 与那一页的基线；与基线相同就说明改回去了，欠着的那一笔作废。返回 null = 没有更新的
   */
  pull?: () => { root: string | null; rel: string; text: string; baseline: string } | null;
}): { state: WikiSaveState; flush: () => Promise<boolean> } {
  const [state, setState] = useState<WikiSaveState>('saved');
  const pendingWrite = useRef<PendingWrite | null>(null);
  const pendingCommit = useRef<{ root: string; rel: string } | null>(null);
  const writing = useRef<Promise<void> | null>(null);
  const writeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const commitTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onSavedRef = useRef({ root, rel, onSaved, guard, pull });
  onSavedRef.current = { root, rel, onSaved, guard, pull };
  /** 已作废的页：这个实例不再写它们，直到换到那一页或 resume */
  const discarded = useRef(new Set<string>());
  /** 上一次提交时停着的页；只在真正换页时撤作废，StrictMode 重跑 effect 不算换页 */
  const currentKey = useRef<string | null>(null);

  const clearTimers = useCallback(() => {
    if (writeTimer.current) { clearTimeout(writeTimer.current); writeTimer.current = null; }
    if (commitTimer.current) { clearTimeout(commitTimer.current); commitTimer.current = null; }
  }, []);

  const doCommit = useCallback(async () => {
    const job = pendingCommit.current;
    if (!job) return;
    pendingCommit.current = null;
    // 提交失败不影响已经落盘的内容（Rust 侧本来也是静默降级）
    await commitWiki(job.root, job.rel).catch(() => {});
  }, []);

  const doWrite = useCallback(async () => {
    // 地图打开前的 flush 必须等正在进行的自动保存完成。
    while (writing.current) await writing.current;
    const job = pendingWrite.current;
    if (!job) return;
    pendingWrite.current = null;
    const key = writeKey(job.root, job.rel);
    if (discarded.current.has(key)) return;
    setState('saving');
    const task = (async () => {
      try {
        const { guard: allow } = onSavedRef.current;
        if (allow && !await allow({ root: job.root, rel: job.rel, text: job.text })) {
          const current = onSavedRef.current;
          if (current.root === job.root && current.rel === job.rel) setState('saved');
          return;
        }
        const forced = forcedWrites.has(key);
        const via = await writeFile(job.root, job.rel, job.text, {
          commit: false,
          ...(forced ? { base: null } : job.base !== undefined ? { base: job.base } : {}),
        });
        if (forced) forcedWrites.delete(key);
        // 经服务写的：归属与停笔提交都由服务记。直写的先落归属再扫描，防止自己的保存被对账成外部编辑
        if (via !== 'service') await markUserEdit(job.root, job.rel, job.text).catch(() => {});
        // 换页期间旧任务仍会完成，但它的正文不能成为新页面的基线。
        const current = onSavedRef.current;
        if (current.root === job.root && current.rel === job.rel) {
          current.onSaved(job.text);
          setState('saved');
        }
        if (via !== 'service') {
          pendingCommit.current = { root: job.root, rel: job.rel };
          if (commitTimer.current) clearTimeout(commitTimer.current);
          commitTimer.current = setTimeout(() => { void doCommit(); }, COMMIT_IDLE_MS);
        }
      } catch (e) {
        // 撞写（wikiService.WikiWriteConflictError；按名字认，测试里 wikiService 常被整个替身）
        if ((e as Error | null)?.name === 'WikiWriteConflictError') {
          // 撞写：这一笔留着（没有更新的就是它），编辑器挂提示条、暂停自动保存，等用户选一边
          if (!pendingWrite.current) pendingWrite.current = job;
          const current = onSavedRef.current;
          if (current.root === job.root && current.rel === job.rel) setState('pending');
          useWikiStore.getState().noteExternalWrite(job.rel);
          return;
        }
        // 保留最新草稿，旧版本写入失败不能覆盖其间的新输入。
        if (!pendingWrite.current) pendingWrite.current = job;
        setState('error');
      }
    })();
    writing.current = task;
    const inflight = inflightWrites.get(key) ?? new Set<Promise<void>>();
    inflight.add(task);
    inflightWrites.set(key, inflight);
    await task;
    inflight.delete(task);
    if (inflight.size === 0 && inflightWrites.get(key) === inflight) inflightWrites.delete(key);
    if (writing.current === task) writing.current = null;
  }, [doCommit]);

  const flush = useCallback(async () => {
    clearTimers();
    const fresh = onSavedRef.current.pull?.();
    if (fresh?.root) {
      const key = writeKey(fresh.root, fresh.rel);
      const job = pendingWrite.current;
      if (fresh.text !== fresh.baseline) pendingWrite.current = { root: fresh.root, rel: fresh.rel, text: fresh.text, base: fresh.baseline };
      else if (job && writeKey(job.root, job.rel) === key) pendingWrite.current = null;
    }
    await doWrite();
    await doCommit();
    return pendingWrite.current === null;
  }, [clearTimers, doWrite, doCommit]);

  useEffect(() => {
    const discard = (key: string) => {
      discarded.current.add(key);
      const job = pendingWrite.current;
      if (job && writeKey(job.root, job.rel) === key) {
        pendingWrite.current = null;
        if (writeTimer.current) { clearTimeout(writeTimer.current); writeTimer.current = null; }
      }
      const commit = pendingCommit.current;
      if (commit && writeKey(commit.root, commit.rel) === key) pendingCommit.current = null;
    };
    const resume = (key: string) => { discarded.current.delete(key); };
    discarders.add(discard);
    resumers.add(resume);
    return () => { discarders.delete(discard); resumers.delete(resume); };
  }, []);

  // 状态属于当前页；上一页的异步保存可能仍在收尾。
  useEffect(() => { setState('saved'); }, [root, rel]);

  // 换到一页就撤掉本实例对它的作废。必须声明在排闹钟之前：同一次提交里新页的第一次保存不能还被挡住。
  // 停在原页时被作废不会走到这里；上一页欠着的那一笔带的是旧 root+rel，照旧被挡。
  useEffect(() => {
    const key = root ? writeKey(root, rel) : null;
    if (key === currentKey.current) return;
    currentKey.current = key;
    if (key) discarded.current.delete(key);
  }, [root, rel]);

  // 内容变了就排一次落盘；期间继续敲字只是把闹钟往后推
  useEffect(() => {
    if (!enabled || !root || text === baseline || discarded.current.has(writeKey(root, rel))) return;
    // 先记下来再看要不要排闹钟：暂缓期间内容一样记着，flush 时照样写得出去
    pendingWrite.current = { root, rel, text, base: baseline };
    setState('pending');
    if (paused) return;
    if (writeTimer.current) clearTimeout(writeTimer.current);
    writeTimer.current = setTimeout(() => { void doWrite(); }, WRITE_DELAY_MS);
    return () => {
      if (writeTimer.current) { clearTimeout(writeTimer.current); writeTimer.current = null; }
    };
  }, [enabled, paused, root, rel, text, baseline, doWrite]);

  // 内容与基线重新一致（刚保存过、或草稿被整份换掉：撞写时选了「载入磁盘版本」）：
  // 没有欠着的活了，状态回到已保存，否则那行会一直挂着「未保存」。失败态不动，交给重试。
  useEffect(() => {
    if (!enabled || !root || text !== baseline || pendingWrite.current) return;
    setState(current => (current === 'pending' ? 'saved' : current));
  }, [enabled, root, rel, text, baseline]);

  // 换页面/卸载：把欠着的活干完再走。pendingWrite 里带着**当时那一页**的 root+rel，
  // 所以这里 flush 的一定是上一页，不会把上一页的正文写进新页面。
  useEffect(() => () => { void flush(); }, [root, rel, flush]);

  // 窗口失焦：切出去之前先落盘并提交，外部 agent 接手时看到的是完整的一版
  useEffect(() => {
    const onBlur = () => { void flush(); };
    window.addEventListener('blur', onBlur);
    return () => window.removeEventListener('blur', onBlur);
  }, [flush]);

  return { state, flush };
}
