/**
 * 转写后清洗（补标点 + 分自然段）的纯逻辑：prompt、红线①校验、分批拼装。浏览器与 Node 都能用——
 * 服务进程里的转写（core/service/node/transcribe）与界面里的 YouTube 字幕清洗共用这一份，只是各自传自己的模型调用。
 *
 * 红线①：绝不改动 ASR 句子边界。每批返回的 idx 集合必须与本批原 idx 集合完全一致，否则该批回退原文。
 */

export interface CleanupSegment {
  idx: number;
  text: string;
}

/** numbered：每行「序号: 文本」的逐句转写结果 */
export function buildCleanupPrompt(numbered: string): string {
  return (
    '下面是语音转写的逐句结果，每行格式为「序号: 文本」。\n' +
    '只做两件事：①为每句补全标点；②把连续的句子归拢成自然段。\n' +
    '严禁合并、拆分、增删或改写句子，序号与句子必须一一对应保持不变。\n' +
    '保持原语言，不要翻译：原文是什么语言就用什么语言输出（Keep the original language; do not translate）。\n' +
    '返回 JSON：{"sentences":[{"idx":0,"text":"补标点后的文本"}...],"paragraphs":[[0,1],[2,3,4]]}' +
    '（paragraphs 为每段包含的句子序号，序号沿用上面给出的原序号）。\n\n' +
    numbered
  );
}

/**
 * 红线①：清洗后必须与原文「句子边界数量/顺序未变」——即返回的 idx 集合与原 idx 集合**完全相同**。
 * 任何增删/合并/拆分都会改变集合 → 返回 false → 调用方回退原始转写。
 */
export function boundariesPreserved(origIdx: number[], returnedIdx: number[]): boolean {
  if (origIdx.length !== returnedIdx.length) return false;
  const ret = new Set(returnedIdx);
  if (ret.size !== origIdx.length) return false; // 返回有重复 idx
  return origIdx.every(i => ret.has(i));
}

/** 一批清洗的归一化结果（已做完红线①校验：失败批 cleanText=原文、groups=整批一段）。 */
export interface NormalizedBatch {
  /** 本批句子的原始 idx（顺序） */
  idxs: number[];
  /** idx → 文本（采纳清洗时为清洗后，否则为原文） */
  cleanText: Record<number, string>;
  /** 段落分组（每组为 idx 列表）；回退批为 [idxs]（整批归一段） */
  groups: number[][];
}

/** 写库用的单句更新（transcript_segments.clean_text / paragraph） */
export interface CleanupUpdate {
  idx: number;
  cleanText: string;
  paragraph: number;
}

/**
 * 纯函数：把分批清洗结果拼成全库 UPDATE 列表。**段号跨批累加**保持全局单调，
 * 每批至少占一个段号，避免相邻批重号。
 */
export function assembleCleanup(batches: NormalizedBatch[]): CleanupUpdate[] {
  const updates: CleanupUpdate[] = [];
  let paraBase = 0;
  for (const b of batches) {
    const paraOf = new Map<number, number>();
    let count = 0;
    b.groups.forEach((g, gi) => {
      if (!Array.isArray(g) || !g.length) return;
      for (const idx of g) paraOf.set(Number(idx), paraBase + gi);
      count = Math.max(count, gi + 1);
    });
    for (const idx of b.idxs) {
      updates.push({
        idx,
        cleanText: b.cleanText[idx] ?? '',
        paragraph: paraOf.get(idx) ?? paraBase, // 漏在分组外的句子 → 归本批第一段
      });
    }
    paraBase += Math.max(count, 1); // 至少占一个段号，下一批接续不重号
  }
  return updates;
}

/** 每批清洗的句子数。长转写按此分批送模型，避免单请求过长 → 模型漏句 → 整篇清洗静默失效。 */
export const CLEANUP_BATCH_SIZE = 100;

/** 调一次模型：给 prompt，回模型的原始文本（JSON 模式） */
export type CleanupChat = (prompt: string) => Promise<string>;

/**
 * 分批清洗、逐批校验红线①，返回要回写的全部更新。某批不一致 / 出错 → 仅该批回退原文，不连累全篇。
 * 没有句子返回空数组。
 */
export async function cleanupSegments(
  segments: readonly CleanupSegment[],
  chat: CleanupChat,
  onBatchError: (err: unknown) => void = () => {},
): Promise<CleanupUpdate[]> {
  if (!segments.length) return [];
  const batches: NormalizedBatch[] = [];
  for (let i = 0; i < segments.length; i += CLEANUP_BATCH_SIZE) {
    const slice = segments.slice(i, i + CLEANUP_BATCH_SIZE);
    const idxs = slice.map(s => s.idx);
    const fallback: Record<number, string> = {};
    for (const s of slice) fallback[s.idx] = s.text;
    try {
      const content = await chat(buildCleanupPrompt(slice.map(s => `${s.idx}: ${s.text}`).join('\n')));
      const parsed = JSON.parse(content || '{}') as { sentences?: Array<{ idx: unknown; text: unknown }>; paragraphs?: unknown };
      const cleaned = new Map<number, string>();
      for (const x of parsed.sentences ?? []) cleaned.set(Number(x.idx), String(x.text ?? '').trim());
      const paragraphs: number[][] = Array.isArray(parsed.paragraphs) ? (parsed.paragraphs as number[][]) : [];
      if (boundariesPreserved(idxs, [...cleaned.keys()])) {
        const cleanText: Record<number, string> = {};
        for (const idx of idxs) cleanText[idx] = cleaned.get(idx) || fallback[idx];
        batches.push({ idxs, cleanText, groups: paragraphs.length ? paragraphs : [idxs] });
      } else {
        batches.push({ idxs, cleanText: fallback, groups: [idxs] });
      }
    } catch (err) {
      onBatchError(err);
      batches.push({ idxs, cleanText: fallback, groups: [idxs] });
    }
  }
  return assembleCleanup(batches);
}
