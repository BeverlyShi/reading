/**
 * context/providers/outlineHint.ts — 大纲存在性提示（大纲 2.0 · PRD 13.5 第一层）
 *
 * 三层供给里最便宜的那一层：**一行**。普通问答只承担这一行的成本，模型据此知道
 * 「这个主题有没有大纲、大概多大」，需要结构时自己去调 read_outline；大纲为空时也要明说，
 * 免得它为了确认「是不是真的空」白读一轮。
 *
 * 点击入口预载骨架时这里也只出一行——骨架另有自己的片段（见 outlinePreload），
 * 一段材料两处描述，措辞迟早漂移。
 *
 * 零 IO：计数在冻结包里（agentAnswerActor 冻结时读一次）。取不到即整段缺席，不编一个假数。
 */

import type { OutlineDigest } from '../../../canvas/outlineRead';
import { SECTION_PRIORITY } from '../contextBudget';
import { makeSection } from '../contextManifest';
import type { ContextProvider, ProviderInput, ProviderOutput } from './types';

/** 「最近更新于 8 月 14 日」；跨年补年份。时间戳非法即不写这一句。 */
function updatedAtText(updatedAt: number | undefined, now: Date): string {
  if (!updatedAt || !Number.isFinite(updatedAt)) return '';
  const date = new Date(updatedAt);
  if (Number.isNaN(date.getTime())) return '';
  const sameYear = date.getFullYear() === now.getFullYear();
  const day = `${date.getMonth() + 1}月${date.getDate()}日`;
  return `，最近更新于${sameYear ? day : `${date.getFullYear()}年${day}`}`;
}

/** 存在性提示那一行。导出供单测直接钉措辞。 */
export function outlineHintLine(
  digest: OutlineDigest,
  topicName: string | undefined,
  now: Date = new Date(),
): string {
  const topic = topicName ? `研究主题「${topicName}」` : '当前研究主题';
  const empty = digest.chapters === 0 && digest.claims === 0 && digest.questions === 0;
  if (empty) {
    return `${topic}（topicId：${digest.topicId}）还没有大纲：要提炼时全部内容都走新建，不必先读一遍。`;
  }
  const parts = [`${digest.chapters} 章`, `${digest.claims} 个观点`];
  if (digest.questions > 0) parts.push(`${digest.questions} 个待研究问题`);
  if (digest.inbox > 0) parts.push(`待整理区 ${digest.inbox} 项`);
  return `${topic}（topicId：${digest.topicId}）已有研究大纲：${parts.join('、')}`
    + `${updatedAtText(digest.updatedAt, now)}；需要大纲结构时用 read_outline 读取，不要凭印象猜。`;
}

export const outlineHintProvider: ContextProvider = {
  id: 'outlineHint',

  async collect(input: ProviderInput): Promise<ProviderOutput> {
    const digest = input.packet.outline?.digest;
    if (!digest) return { sections: [] };
    return { sections: [makeSection({
      id: 'outline:hint',
      provider: 'outlineHint',
      priority: SECTION_PRIORITY.outlineHint,
      render: {
        target: 'system',
        text: outlineHintLine(digest, input.packet.environment.topicName),
      },
      provenance: { kind: 'runtime', ids: [digest.topicId] },
    })] };
  },
};
