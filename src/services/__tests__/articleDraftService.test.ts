/**
 * articleDraftService.test.ts — 大纲 → 文章草稿（大纲 2.0 · 阶段 5）
 *
 * 钉两件事：
 *   ① 上下文组装——章序 / 观点序 / 层级照大纲，材料双源（新表行与旧卡回退行都进），
 *      待整理区不进，范围外的语义关系被排除、范围内的每条只出现一次，超长走材料预算收口；
 *   ② 流式服务——拼装、中断（半篇照样交出去）、空范围不发调用。
 * 骨架档 / 详情档与 chatStream 全部走 deps 注入（同 outlineTools 测试的打桩口径）。
 */
import { describe, it, expect, vi } from 'vitest';
import {
  EmptyOutlineScopeError, generateArticleDraft, loadArticleDraftContext,
  MATERIAL_MAX_CHARS, MATERIAL_TOTAL_BUDGET, type ArticleDraftDeps,
} from '../articleDraftService';
import { buildArticleDraftUserPrompt } from '../prompts/articleDraft';
import type { OutlineNodeDetail, OutlineSkeleton, OutlineSkeletonNode } from '../canvas/outlineRead';
import type { ChatResult, LlmMessage, StreamHandlers } from '../llm/types';

const node = (id: string, text: string, children?: OutlineSkeletonNode[]): OutlineSkeletonNode => ({
  id, kind: 'claim', text, materials: 0, relations: 0, ...(children ? { children } : {}),
});

const SKELETON: OutlineSkeleton = {
  topicId: 't1',
  outlineVersion: 3,
  chapters: [
    { id: 'i1', title: '第一章：睡眠债', nodes: [node('c1', '补觉无法完全逆转损伤', [node('c2', '认知损伤按天累积')])] },
    { id: 'i2', title: '第二章：策略', nodes: [node('c3', '固定起床时间最有效')] },
  ],
  inbox: [node('c9', '待整理的半截想法')],
};

const detail = (id: string, over: Partial<OutlineNodeDetail> = {}): OutlineNodeDetail => ({
  id, kind: 'claim', text: id, materials: [], relations: [], ...over,
});

function deps(over: Partial<ArticleDraftDeps> = {}): ArticleDraftDeps {
  return {
    loadSkeleton: async () => SKELETON,
    loadDetails: async (_topicId, ids) => ids.map(id => detail(id)),
    stream: async () => ({ content: '', finishReason: 'stop' }),
    ...over,
  };
}

describe('上下文组装', () => {
  it('整纲：章序 / 观点序 / 层级照大纲，待整理区不进', async () => {
    const asked: string[][] = [];
    const ctx = await loadArticleDraftContext({ topicId: 't1' }, deps({
      loadDetails: async (_t, ids) => { asked.push(ids); return ids.map(id => detail(id)); },
    }));

    expect(ctx.scopeKind).toBe('outline');
    expect(ctx.chapters.map(c => c.title)).toEqual(['第一章：睡眠债', '第二章：策略']);
    expect(ctx.chapters[0].nodes[0].text).toBe('补觉无法完全逆转损伤');
    expect(ctx.chapters[0].nodes[0].children[0].text).toBe('认知损伤按天累积');
    // 待整理区的 c9 既不取详情、也不出现在结构里（PRD 5.7）
    expect(asked[0]).toEqual(['c1', 'c2', 'c3']);
    expect(buildArticleDraftUserPrompt(ctx)).not.toContain('待整理的半截想法');
  });

  it('单章：只取那一章，其余章节不进上下文', async () => {
    const ctx = await loadArticleDraftContext({ topicId: 't1', islandId: 'i2' }, deps());

    expect(ctx.scopeKind).toBe('chapter');
    expect(ctx.chapters.map(c => c.title)).toEqual(['第二章：策略']);
    expect(ctx.nodeCount).toBe(1);
  });

  it('材料双源：新表材料与旧卡回退材料都进正文', async () => {
    const ctx = await loadArticleDraftContext({ topicId: 't1' }, deps({
      loadDetails: async (_t, ids) => ids.map(id => detail(id, {
        materials: id === 'c1'
          ? [{ id: 'm1', content: '实验里补觉组反应时仍慢 12%', role: 'evidence' }]
          : id === 'c3'
            ? [{ id: 'n1', content: '旧卡里的那段正文', legacy: true }]
            : [],
      })),
    }));

    const prompt = buildArticleDraftUserPrompt(ctx);
    expect(prompt).toContain('（证据）实验里补觉组反应时仍慢 12%');
    expect(prompt).toContain('旧卡里的那段正文');
    expect(ctx.materialsTruncated).toBe(false);
  });

  it('语义关系：范围外的排除，范围内的只按起点收一次', async () => {
    const ctx = await loadArticleDraftContext({ topicId: 't1', islandId: 'i1' }, deps({
      loadDetails: async (_t, ids) => ids.map(id => detail(id, {
        text: id === 'c1' ? '补觉无法完全逆转损伤' : '认知损伤按天累积',
        relations: id === 'c1'
          ? [
            { direction: 'out', type: 'supports', otherId: 'c2', otherText: '认知损伤按天累积' },
            // 范围外（c3 在第二章）：两端都在范围内才进
            { direction: 'out', type: 'conflicts', otherId: 'c3', otherText: '固定起床时间最有效' },
          ]
          : [{ direction: 'in', type: 'supports', otherId: 'c1', otherText: '补觉无法完全逆转损伤' }],
      })),
    }));

    expect(ctx.relations).toEqual([
      { fromText: '补觉无法完全逆转损伤', toText: '认知损伤按天累积', label: '支撑' },
    ]);
  });

  it('超长大纲：材料按大纲顺序先来先得，预算耗尽后只记条数', async () => {
    // 单条超上限先截断（旧卡回退常拼出整张卡），再按顺序吃总预算：吃满前的进、之后的只记数
    const fat = Array.from({ length: Math.ceil(MATERIAL_TOTAL_BUDGET / MATERIAL_MAX_CHARS) },
      (_v, i) => ({ id: `m${i}`, content: 'x'.repeat(MATERIAL_MAX_CHARS * 2) }));
    const ctx = await loadArticleDraftContext({ topicId: 't1' }, deps({
      loadDetails: async (_t, ids) => ids.map(id => detail(id, {
        materials: id === 'c1' ? fat : [{ id: `m-${id}`, content: '后面这条挤不进来了' }],
      })),
    }));

    const kept = ctx.chapters[0].nodes[0].materials;
    expect(kept[kept.length - 1].content.endsWith('…')).toBe(true);
    expect(ctx.chapters[1].nodes[0].materials).toHaveLength(0);
    expect(ctx.chapters[1].nodes[0].omitted).toBe(1);
    expect(ctx.materialsTruncated).toBe(true);
    // 结构不因预算丢失：观点陈述照样在
    expect(ctx.chapters[1].nodes[0].text).toBe('固定起床时间最有效');
  });
});

describe('流式生成', () => {
  const streamOf = (chunks: string[], opts: { abortAt?: number } = {}) =>
    async (_messages: LlmMessage[], handlers: StreamHandlers, o: { signal?: AbortSignal }): Promise<ChatResult> => {
      let full = '';
      for (const [i, chunk] of chunks.entries()) {
        if (opts.abortAt === i) throw new DOMException('Aborted', 'AbortError');
        full += chunk;
        handlers.onDelta?.(chunk, full);
        void o;
      }
      return { content: full, finishReason: 'stop' };
    };

  it('逐段拼装：onDelta 累积值与返回正文一致', async () => {
    const seen: string[] = [];
    const result = await generateArticleDraft(
      { topicId: 't1' },
      { onDelta: token => seen.push(token) },
      { deps: deps({ stream: streamOf(['## 睡眠债\n', '补觉救不回来。']) }) },
    );

    expect(seen).toEqual(['## 睡眠债\n', '补觉救不回来。']);
    expect(result).toEqual({ text: '## 睡眠债\n补觉救不回来。', aborted: false });
  });

  it('中断：半篇草稿照样交出去，不上抛 AbortError', async () => {
    const result = await generateArticleDraft(
      { topicId: 't1' },
      {},
      { deps: deps({ stream: streamOf(['## 睡眠债\n', '这段不会到'], { abortAt: 1 }) }) },
    );

    expect(result).toEqual({ text: '## 睡眠债\n', aborted: true });
  });

  it('系统 prompt 与用户 prompt 各一条，长输出上限已给', async () => {
    let sent: LlmMessage[] = [];
    let maxTokens: number | undefined;
    await generateArticleDraft({ topicId: 't1' }, {}, {
      deps: deps({
        stream: async (messages, _h, o) => {
          sent = messages;
          maxTokens = o.maxTokens;
          return { content: '正文', finishReason: 'stop' };
        },
      }),
    });

    expect(sent.map(m => m.role)).toEqual(['system', 'user']);
    expect(sent[0].content).toContain('结构只由大纲决定');
    expect(sent[1].content).toContain('第一章：睡眠债');
    expect(maxTokens).toBe(8192);
  });

  it('空范围：抛错且不发起模型调用', async () => {
    const stream = vi.fn();
    await expect(generateArticleDraft({ topicId: 't1', islandId: '不存在' }, {}, {
      deps: deps({ stream }),
    })).rejects.toBeInstanceOf(EmptyOutlineScopeError);
    expect(stream).not.toHaveBeenCalled();
  });
});
