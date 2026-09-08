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
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { markUserEdit } from '@/services/wiki/pageAttribution';
import { commitWiki, writeFile } from '@/services/wiki/wikiService';

/** 停笔多久落盘 */
const WRITE_DELAY_MS = 800;
/** 落盘后再静置多久提交一次 git */
const COMMIT_IDLE_MS = 6000;

export type WikiSaveState = 'saved' | 'pending' | 'saving' | 'error';

interface PendingWrite {
  root: string;
  rel: string;
  text: string;
}

export function useWikiAutoSave({ root, rel, text, baseline, enabled, paused, onSaved }: {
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
}): { state: WikiSaveState; flush: () => Promise<boolean> } {
  const [state, setState] = useState<WikiSaveState>('saved');
  const pendingWrite = useRef<PendingWrite | null>(null);
  const pendingCommit = useRef<{ root: string; rel: string } | null>(null);
  const writing = useRef<Promise<void> | null>(null);
  const writeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const commitTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onSavedRef = useRef({ root, rel, onSaved });
  onSavedRef.current = { root, rel, onSaved };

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
    setState('saving');
    const task = (async () => {
      try {
        await writeFile(job.root, job.rel, job.text, { commit: false });
        // 先落归属再扫描，防止自己的保存被对账成外部编辑。
        await markUserEdit(job.root, job.rel, job.text).catch(() => {});
        // 换页期间旧任务仍会完成，但它的正文不能成为新页面的基线。
        const current = onSavedRef.current;
        if (current.root === job.root && current.rel === job.rel) {
          current.onSaved(job.text);
          setState('saved');
        }
        pendingCommit.current = { root: job.root, rel: job.rel };
        if (commitTimer.current) clearTimeout(commitTimer.current);
        commitTimer.current = setTimeout(() => { void doCommit(); }, COMMIT_IDLE_MS);
      } catch {
        // 保留最新草稿，旧版本写入失败不能覆盖其间的新输入。
        if (!pendingWrite.current) pendingWrite.current = job;
        setState('error');
      }
    })();
    writing.current = task;
    await task;
    if (writing.current === task) writing.current = null;
  }, [doCommit]);

  const flush = useCallback(async () => {
    clearTimers();
    await doWrite();
    await doCommit();
    return pendingWrite.current === null;
  }, [clearTimers, doWrite, doCommit]);

  // 状态属于当前页；上一页的异步保存可能仍在收尾。
  useEffect(() => { setState('saved'); }, [root, rel]);

  // 内容变了就排一次落盘；期间继续敲字只是把闹钟往后推
  useEffect(() => {
    if (!enabled || !root || text === baseline) return;
    // 先记下来再看要不要排闹钟：暂缓期间内容一样记着，flush 时照样写得出去
    pendingWrite.current = { root, rel, text };
    setState('pending');
    if (paused) return;
    if (writeTimer.current) clearTimeout(writeTimer.current);
    writeTimer.current = setTimeout(() => { void doWrite(); }, WRITE_DELAY_MS);
    return () => {
      if (writeTimer.current) { clearTimeout(writeTimer.current); writeTimer.current = null; }
    };
  }, [enabled, paused, root, rel, text, baseline, doWrite]);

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
