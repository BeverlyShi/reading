/**
 * prompts/articleDraft.ts — 大纲 → 文章草稿（articleDraftService，大纲 2.0 阶段 5）的 prompt。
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

export const ARTICLE_DRAFT_SYSTEM_PROMPT = `你在把一份研究大纲写成一篇文章草稿。

写作契约：
1. 结构只由大纲决定：章节顺序、观点顺序、层级一律照给定结构走，不新增小节、不合并、不重排。
2. 观点是骨：每个观点陈述都要在对应小节里成为核心判断，可以改写措辞，但不能改变判断本身。
3. 材料是肉：论证、例子、解释只能来自该观点下的材料。材料少就把话说少，不拿自己的知识补写。
4. 语义关系（支撑 / 反驳 / 冲突 / 引用 等）用来组织论证和段落过渡——该承接的承接、该对照的对照，
   不要在正文里逐条罗列成「A 支撑 B」这样的清单，也不得据此改变大纲顺序。
5. 问题节点保持疑问姿态：写成尚待回答的问题，不要替它编一个结论。
6. 不编造大纲之外的内容：没有材料支撑的数据、人名、机构、出处、引文一律不写。

输出格式：
- 直接输出 Markdown 正文，不要前言、说明、也不要「以下是草稿」之类的话。
- 每个章节用二级标题（##），章节下的顶层观点用三级标题（###），更深层级依次下沉。
- 标题写成读得下去的小标题，不要照抄观点陈述全文。
- 用中文写作，语气平实，以论证推进为主，不写套话式的开场白与总结陈词。`;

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
