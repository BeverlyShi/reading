/**
 * prompts/articleDraft.ts — 大纲 → 文章（articleDraftService 的写作执行器）的用户侧 prompt。
 * 系统侧契约在 prompts/skills/articleWriting.ts，这里只负责把取材结果铺成文本。
 *
 * 上下文只有三样：大纲结构（章序 / 观点序 / 层级）、观点陈述、观点下的材料正文，
 * 外加范围内两端都在的语义关系。待整理区与画布坐标不进来（PRD 5.7 / 5.8），
 * 所以 prompt 也不需要交代它们的存在。
 */

import type { MaterialRole } from '../canvas/types';

/** 材料角色 → 中文（只作组织提示，不代表内容形态，PRD 5.4）。 */
const ROLE_CN: Record<MaterialRole, string> = {
  evidence: '证据',
  example: '例子',
  definition: '定义',
  mechanism: '机制',
  step: '步骤',
};

/** 上下文里的一条材料（正文已按预算截断，role 缺省即不标注）。 */
export interface DraftMaterial {
  content: string;
  role?: MaterialRole;
}

export interface DraftNode {
  kind: 'claim' | 'question';
  text: string;
  materials: DraftMaterial[];
  /** 预算用尽被省掉的材料条数（>0 时提示模型此处材料不全）。 */
  omitted: number;
  children: DraftNode[];
}

export interface DraftChapter {
  title: string;
  nodes: DraftNode[];
}

/** 一条范围内的语义关系（两端都已进入本次生成范围）。 */
export interface DraftRelation {
  fromText: string;
  toText: string;
  /** 中文关系标签（relationship_label 优先，缺省回退类型中文名）。 */
  label: string;
}

export interface ArticleDraftPromptInput {
  /** 'outline' 整纲 / 'chapter' 单章。 */
  scopeKind: 'outline' | 'chapter';
  chapters: DraftChapter[];
  relations: DraftRelation[];
  /** 材料预算用尽 → 部分材料没进上下文，明说一声比让模型以为「就这么点」强。 */
  materialsTruncated: boolean;
}

/** 一个节点 → 缩进块（层级靠缩进传达，压平会让「挂在谁下面」消失）。 */
function renderNode(node: DraftNode, depth: number): string[] {
  const pad = '  '.repeat(depth);
  const lines = [`${pad}- ${node.kind === 'question' ? '问题' : '观点'}：${node.text}`];
  for (const m of node.materials) {
    lines.push(`${pad}  · ${m.role ? `（${ROLE_CN[m.role]}）` : ''}${m.content}`);
  }
  if (node.omitted > 0) lines.push(`${pad}  · （另有 ${node.omitted} 条材料因篇幅未列出）`);
  for (const child of node.children) lines.push(...renderNode(child, depth + 1));
  return lines;
}

/**
 * 写作指示走**第二个参数**而不是并进 input：input 的形状就是取材结果（ArticleDraftContext），
 * 指示是另一路来的东西（用户经 agent 转述）。旧调用一个字不用改。
 */
export function buildArticleDraftUserPrompt(
  input: ArticleDraftPromptInput,
  opts: { instruction?: string } = {},
): string {
  const structure = input.chapters
    .map((ch, i) => [`## 第 ${i + 1} 章：${ch.title}`, ...ch.nodes.flatMap(n => renderNode(n, 0))].join('\n'))
    .join('\n\n');

  const parts = [
    input.scopeKind === 'chapter'
      ? '生成范围：大纲中的一个章节，写成文章里的一节。'
      : '生成范围：整份大纲，写成一篇完整文章。',
    '',
    '【大纲结构与材料】',
    structure,
  ];

  if (input.relations.length > 0) {
    parts.push(
      '',
      '【范围内的语义关系】（用于组织论证与过渡，不改变上面的顺序）',
      ...input.relations.map(r => `- 「${r.fromText}」→ ${r.label} →「${r.toText}」`),
    );
  }
  if (input.materialsTruncated) {
    parts.push('', '注意：本次材料超出篇幅上限，靠后的部分观点材料未全部列出，就已给出的内容写，不要脑补缺口。');
  }
  const instruction = opts.instruction?.trim();
  if (instruction) {
    parts.push(
      '',
      '【写作指示】（用户对这篇文章提的额外要求）',
      instruction,
      '在不违背上面材料的前提下照办；指示与材料冲突时以材料事实为准，也不要因此增删章节或改变顺序。',
    );
  }
  parts.push('', '请据此写出文章草稿。');
  return parts.join('\n');
}
