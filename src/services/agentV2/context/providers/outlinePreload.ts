/**
 * context/providers/outlinePreload.ts — 大纲骨架预载（大纲 2.0 · PRD 13.5 第三层）
 *
 * 点击「提炼到画布」时意图已经明确：模型必然要先看一遍大纲才挂得上去，与其让它花一轮
 * read_outline 换回同一份骨架，不如冻结时就读好摆上桌。所以本片段**只在有 extraction 载荷的
 * 任务里出现**——普通问答白读一遍整份大纲是纯浪费，那时只留 outlineHint 那一行。
 *
 * 与 outlineHint 并存不冲突：hint 回答「有没有、多大」（存在性），这里回答「长什么样」（结构），
 * 所以这一段不再重复那几个统计数字，免得同一份材料两处描述、措辞迟早漂移。
 *
 * 只有陈述句与计数，没有材料正文（骨架档的口径本就如此）；骨架是冻结时的快照，所以末尾要
 * 明说「要最新版本或节点详情就调 read_outline」——模型据 outlineVersion 提交计划，
 * 而一轮之内用户可能自己在画布上改过。
 *
 * 候选观点（packet.outline.candidates）跟在骨架后面：那是冻结时按来源消息向量召回的既有观点，
 * 只是注意力辅助，措辞与判定纪律都在 claimCandidateHint 里，本模块不另起炉灶。
 *
 * 零 IO：骨架与候选都在冻结包里（agentAnswerActor 冻结时读一次）。取不到即整段缺席。
 */

import { claimCandidateHint } from '../../../canvas/claimEmbedding';
import type { OutlineSkeleton, OutlineSkeletonNode } from '../../../canvas/outlineRead';
import { SECTION_PRIORITY } from '../contextBudget';
import { makeSection } from '../contextManifest';
import type { ContextProvider, ProviderInput, ProviderOutput } from './types';

/** 节点行尾的计数：只报非零项，零值全省——「材料 0 · 关系 0」占位却不带信息。 */
function metaOf(node: OutlineSkeletonNode): string {
  const parts: string[] = [];
  if (node.materials > 0) parts.push(`材料 ${node.materials}`);
  if (node.relations > 0) parts.push(`关系 ${node.relations}`);
  if (node.userEdited) parts.push('用户改过陈述');
  return parts.length > 0 ? `（${parts.join(' · ')}）` : '';
}

/** 一个节点及其后代。缩进即层级：压平会让「挂在谁下面」在模型眼里消失。 */
function nodeLines(node: OutlineSkeletonNode, depth: number): string[] {
  const indent = '  '.repeat(depth);
  const kind = node.kind === 'question' ? '待研究问题：' : '';
  const lines = [`${indent}- [${node.id}] ${kind}${node.text}${metaOf(node)}`];
  for (const child of node.children ?? []) lines.push(...nodeLines(child, depth + 1));
  return lines;
}

/** 骨架正文。导出供单测直接钉措辞。 */
export function outlineSkeletonText(skeleton: OutlineSkeleton): string {
  const lines: string[] = [
    `【研究大纲骨架｜topicId：${skeleton.topicId}｜outlineVersion：${skeleton.outlineVersion}】`,
  ];
  if (skeleton.chapters.length === 0) {
    lines.push('（还没有章节）');
  }
  skeleton.chapters.forEach((chapter, index) => {
    lines.push(`第 ${index + 1} 章「${chapter.title}」（${chapter.id}）`);
    if (chapter.nodes.length === 0) lines.push('  （本章下还没有观点）');
    for (const node of chapter.nodes) lines.push(...nodeLines(node, 1));
  });
  if (skeleton.inbox.length > 0) {
    lines.push('待整理区（还没归入任何章节）：');
    for (const node of skeleton.inbox) lines.push(...nodeLines(node, 1));
  }
  lines.push(
    `以上是本轮冻结时预载的骨架（只有陈述与计数，不含材料正文）：提交变更计划时 basedOnVersion`
    + ` 抄 ${skeleton.outlineVersion}；需要最新版本或某个节点的材料 / 关系详情，用 read_outline 再读一次。`,
  );
  return lines.join('\n');
}

export const outlinePreloadProvider: ContextProvider = {
  id: 'outlinePreload',

  async collect(input: ProviderInput): Promise<ProviderOutput> {
    const outline = input.packet.outline;
    // 骨架只为提炼任务预载；对话入口即便捎上了骨架也不铺开（那是三层供给的分工）
    if (!outline?.extraction || !outline.skeleton) return { sections: [] };
    const skeleton = outline.skeleton;
    if (skeleton.chapters.length === 0 && skeleton.inbox.length === 0) return { sections: [] };

    const candidates = claimCandidateHint(outline.candidates ?? []);
    const text = candidates
      ? `${outlineSkeletonText(skeleton)}\n\n${candidates}`
      : outlineSkeletonText(skeleton);
    return { sections: [makeSection({
      id: 'outline:preload',
      provider: 'outlinePreload',
      priority: SECTION_PRIORITY.outlinePreload,
      render: { target: 'system', text },
      provenance: { kind: 'runtime', ids: [skeleton.topicId] },
    })] };
  },
};
