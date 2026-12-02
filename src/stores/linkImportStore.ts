/**
 * linkImportStore — 正文链接一键导入的进行中 / 失败状态（2026-12-02）
 *
 * 按规范化后的网址记（normalizeLinkUrl）：同一网址正在导入就不再导第二次；悬停卡与正文里链接后面的小转圈
 * 都看这一份。成功后条目清掉，失败的留着（卡片里出原因与「重试」），重试时覆盖。
 */

import { create } from 'zustand';

export type LinkImportJob =
  | { status: 'busy' }
  | { status: 'failed'; reason: string };

interface LinkImportStore {
  /** 规范化网址 → 状态 */
  jobs: Record<string, LinkImportJob>;
  setJob: (key: string, job: LinkImportJob) => void;
  clearJob: (key: string) => void;
}

export const useLinkImportStore = create<LinkImportStore>(set => ({
  jobs: {},
  setJob: (key, job) => set(s => ({ jobs: { ...s.jobs, [key]: job } })),
  clearJob: key => set(s => {
    if (!(key in s.jobs)) return s;
    const jobs = { ...s.jobs };
    delete jobs[key];
    return { jobs };
  }),
}));

/** 正在导入的网址（规范化后） */
export function busyLinkKeys(jobs: Record<string, LinkImportJob>): Set<string> {
  return new Set(Object.entries(jobs).flatMap(([key, job]) => (job.status === 'busy' ? [key] : [])));
}
