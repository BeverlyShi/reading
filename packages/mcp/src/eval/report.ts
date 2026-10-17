/**
 * report.ts — 一次跑批的 summary.json 与 report.md。
 *
 * summary.json 给查看器列跑批、出格子用；report.md 是一张表（题号 / 标题 / 每遍结果 / 判定 /
 * 每遍的工具序列），末尾统计通过 / 不稳定 / 失败。
 */

import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { ToolDefLayout } from '@reading/core/tools';

import type { CaseVerdict } from './judge.js';

export interface SummaryAttempt {
  n: number;
  pass: boolean;
  reasons: string[];
  toolSeq: string;
}

export interface SummaryCase {
  caseId: string;
  title: string;
  attempts: SummaryAttempt[];
  verdict: CaseVerdict;
}

export interface RunSummary {
  runId: string;
  startedAt: number;
  endedAt?: number;
  model: { provider: string; id: string; reasoning?: string };
  /** --system 文件路径；没给为 null */
  system: string | null;
  lang: 'zh' | 'en';
  writeMode: 'dry' | 'real';
  /** 工具说明拼法（--layout）；批 2b 之前的 summary 没有这个字段，等同 'mcp' */
  layout: ToolDefLayout;
  /** 带了哪些插件 skill（--skills / ask）；没带就没有这个字段 */
  skills?: string[];
  /** --kernel full：内置助手本体；没有这个字段 = bare */
  kernel?: 'full';
  cases: SummaryCase[];
}

export const VERDICT_LABEL: Record<CaseVerdict, string> = { pass: '通过', unstable: '不稳定', fail: '失败' };

/** 表格单元格里的竖线与换行会搅乱 markdown 表 */
const cell = (s: string) => s.replace(/\|/g, '\\|').replace(/\n/g, ' ');

export function renderReport(summary: RunSummary): string {
  const lines: string[] = [];
  const model = `${summary.model.provider}/${summary.model.id}${summary.model.reasoning ? `（思考 ${summary.model.reasoning}）` : ''}`;
  lines.push(`# 评测报告 ${summary.runId}`);
  lines.push('');
  lines.push(`- 模型：${model}`);
  lines.push(`- 系统提示词文件：${summary.system ?? '无'}（开头固定一句运行信息${summary.layout === 'split' ? '，split 拼法下规则层也在这里' : ''}）`);
  lines.push(`- 语言：${summary.lang}　写入：${summary.writeMode === 'dry' ? '拦截（dry）' : '真实写入'}`);
  if (summary.kernel === 'full') lines.push('- 内核：full（内置助手本体：深读提示词 + 守门 + Pi 读 wiki 工具 + 插件 skill，系统提示词文件与说明拼法不生效）');
  lines.push(`- 工具说明拼法：${summary.layout === 'split' ? 'split（规则层进系统提示词）' : 'mcp（说明 = 参数层 + 规则层）'}`);
  lines.push('');
  lines.push('| 题号 | 标题 | 各遍 | 判定 | 工具序列 |');
  lines.push('| --- | --- | --- | --- | --- |');
  for (const c of summary.cases) {
    const marks = c.attempts.map(a => (a.pass ? '✓' : '✗')).join(' ');
    const seqs = c.attempts.map(a => `#${a.n} ${cell(a.toolSeq)}`).join('<br>');
    lines.push(`| ${cell(c.caseId)} | ${cell(c.title)} | ${marks} | ${VERDICT_LABEL[c.verdict]} | ${seqs} |`);
  }
  const failed = summary.cases.filter(c => c.attempts.some(a => !a.pass));
  if (failed.length) {
    lines.push('');
    lines.push('## 未通过原因');
    for (const c of failed) {
      for (const a of c.attempts.filter(x => !x.pass)) {
        lines.push(`- ${c.caseId} #${a.n}：${a.reasons.join('；') || '（无原因）'}`);
      }
    }
  }
  const count = (v: CaseVerdict) => summary.cases.filter(c => c.verdict === v).length;
  lines.push('');
  lines.push(`通过 ${count('pass')} / 不稳定 ${count('unstable')} / 失败 ${count('fail')}（共 ${summary.cases.length} 题）`);
  return `${lines.join('\n')}\n`;
}

export async function writeRunFiles(dir: string, summary: RunSummary): Promise<string> {
  const report = renderReport(summary);
  await writeFile(join(dir, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`);
  await writeFile(join(dir, 'report.md'), report);
  return report;
}
