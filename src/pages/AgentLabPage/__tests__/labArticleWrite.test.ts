/**
 * AgentLabPage/__tests__/labArticleWrite.test.ts — Skill Lab 写作试跑的三处要害
 *
 * 1. **不落库、不惊动画布**：产出物三件 CRUD 与写作事件全部换成 spy，断言它们一次都没被碰过
 *    ——画布订阅着 articleEvents，试跑发一条就会在真画布上冒出一个不存在的节点，而这件事
 *    没有任何一处会报错；
 * 2. **编辑区那份 skill 真的发出去了**：写作执行器的 system prompt 就是这一段，替不掉的话
 *    这一 tab 什么都没在测；
 * 3. 中断照常回执 aborted（半篇也是结果，不是异常）。
 */

import { describe, expect, it, vi } from 'vitest';

// 产出物 CRUD 与写作事件：试跑的内存桩绝不该落到它们头上
vi.mock('@/services/canvas/articles', () => ({
  beginArticleWrite: vi.fn(),
  updateArticleContent: vi.fn(),
  finishArticleWrite: vi.fn(),
}));
vi.mock('@/services/canvas/articleEvents', () => ({
  emitArticleWrite: vi.fn(),
  onArticleWrite: vi.fn(),
}));

import { beginArticleWrite, finishArticleWrite, updateArticleContent } from '@/services/canvas/articles';
import { emitArticleWrite } from '@/services/canvas/articleEvents';
import { ARTICLE_WRITING_SKILL } from '@/services/prompts/skills/articleWriting';
import type { OutlineNodeDetail, OutlineSkeleton } from '@/services/canvas/outlineRead';
import type { ArticleDraftDeps } from '@/services/articleDraftService';
import type { ChatResult, LlmMessage, StreamHandlers } from '@/services/llm/types';
import {
  LAB_ARTICLE_ID, runLabArticleWrite, summarizeArticleDraftContext,
} from '../labRuntime';
import { loadArticleDraftContext } from '@/services/articleDraftService';

const TOPIC_ID = 'prj_lab';

const SKELETON: OutlineSkeleton = {
  topicId: TOPIC_ID,
  outlineVersion: 2,
  chapters: [
    {
      id: 'isl1',
      title: '苦难的形状',
      nodes: [
        {
          id: 'c1', kind: 'claim', text: '苦难在书里是时间本身', materials: 2, relations: 0,
          children: [{ id: 'c2', kind: 'claim', text: '失去一次比一次彻底', materials: 1, relations: 0 }],
        },
      ],
    },
    { id: 'isl2', title: '叙述的克制', nodes: [{ id: 'c3', kind: 'claim', text: '不抒情才写得下去', materials: 0, relations: 0 }] },
  ],
  inbox: [],
};

const DETAILS: Record<string, OutlineNodeDetail> = {
  c1: {
    id: 'c1', kind: 'claim', text: '苦难在书里是时间本身',
    materials: [{ id: 'm1', content: '福贵送走了每一个亲人' }, { id: 'm2', content: '叙述始终是平的' }],
    relations: [{ direction: 'out', type: 'supports', otherId: 'c2', otherText: '失去一次比一次彻底' }],
  },
  c2: {
    id: 'c2', kind: 'claim', text: '失去一次比一次彻底',
    materials: [{ id: 'm3', content: '有庆之死写得最短' }], relations: [],
  },
  c3: { id: 'c3', kind: 'claim', text: '不抒情才写得下去', materials: [], relations: [] },
};

/** 取材走注入的骨架 / 详情（真 loadArticleDraftContext 的组装逻辑照跑） */
function draftDeps(over: Partial<ArticleDraftDeps> = {}): Partial<ArticleDraftDeps> {
  return {
    loadSkeleton: async () => SKELETON,
    loadDetails: async (_topicId, ids) => ids.map(id => DETAILS[id]),
    ...over,
  };
}

const streamOf = (chunks: string[], opts: { throwAt?: number } = {}) =>
  async (_messages: LlmMessage[], handlers: StreamHandlers): Promise<ChatResult> => {
    let full = '';
    for (const [i, chunk] of chunks.entries()) {
      if (opts.throwAt === i) throw new DOMException('Aborted', 'AbortError');
      full += chunk;
      handlers.onDelta?.(chunk, full);
    }
    return { content: full, finishReason: 'stop' };
  };

describe('写作试跑（dry-run）', () => {
  it('真 CRUD 与写作事件一次都没被碰过，增量只经回调上抛', async () => {
    vi.clearAllMocks();
    const deltas: string[] = [];
    const receipt = await runLabArticleWrite({
      topicId: TOPIC_ID,
      skillText: ARTICLE_WRITING_SKILL,
      onDelta: content => deltas.push(content),
      draftDeps: draftDeps({ stream: streamOf(['## 苦难的形状\n', '福贵没有哭。']) }),
    });

    expect(receipt).toEqual({ status: 'done', scopeLabel: '整份大纲', chars: 15 });
    expect(deltas[deltas.length - 1]).toBe('## 苦难的形状\n福贵没有哭。');
    // 要害：产出物一行都没落库，画布订阅的那条事件流一声都没响
    expect(beginArticleWrite).not.toHaveBeenCalled();
    expect(updateArticleContent).not.toHaveBeenCalled();
    expect(finishArticleWrite).not.toHaveBeenCalled();
    expect(emitArticleWrite).not.toHaveBeenCalled();
  });

  it('编辑区那份 skill 就是执笔那次调用的 system prompt', async () => {
    const edited = '写作 skill（实验版）：只写三句话，每句不超过十个字。';
    let sent: LlmMessage[] = [];
    await runLabArticleWrite({
      topicId: TOPIC_ID,
      islandId: 'isl1',
      instruction: '口语化一点',
      skillText: edited,
      onDelta: () => {},
      draftDeps: draftDeps({
        stream: async messages => { sent = messages; return { content: '正文', finishReason: 'stop' }; },
      }),
    });

    expect(sent.map(m => m.role)).toEqual(['system', 'user']);
    expect(sent[0].content).toBe(edited);
    expect(sent[0].content).not.toContain('写作契约');
    // 范围与写作指示照常进 user 侧（skill 换掉的只是纪律那一段）
    expect(sent[1].content).toContain('苦难在书里是时间本身');
    expect(sent[1].content).toContain('口语化一点');
  });

  it('中断：回执 aborted，半篇照常上屏', async () => {
    const deltas: string[] = [];
    const receipt = await runLabArticleWrite({
      topicId: TOPIC_ID,
      skillText: ARTICLE_WRITING_SKILL,
      onDelta: content => deltas.push(content),
      draftDeps: draftDeps({ stream: streamOf(['## 苦难的形状\n', '这段不会到'], { throwAt: 1 }) }),
    });

    expect(receipt.status).toBe('aborted');
    expect(receipt.chars).toBe(9);
    expect(deltas[deltas.length - 1]).toBe('## 苦难的形状\n');
  });

  it('产出物 id 固定：页面的「停止」只拿得到 id，靠它才中止得了', () => {
    expect(LAB_ARTICLE_ID).toBe('agent-lab:article');
  });
});

describe('取材包概况', () => {
  it('按章聚合观点数 / 材料数 / 截断数，子观点并进它的顶层观点', async () => {
    const context = await loadArticleDraftContext({ topicId: TOPIC_ID }, {
      ...draftDeps(),
      stream: async () => ({ content: '', finishReason: 'stop' }),
    } as ArticleDraftDeps);
    const summary = summarizeArticleDraftContext(context);

    expect(summary.scopeKind).toBe('outline');
    expect(summary.nodeCount).toBe(3);
    expect(summary.relations).toBe(1);
    expect(summary.materialsTruncated).toBe(false);
    expect(summary.chapters).toEqual([
      {
        title: '苦难的形状',
        nodes: 2,
        materials: 3,
        omitted: 0,
        // 子观点 c2 的那一条材料并进 c1 这一行（两层视图，不展开到叶）
        claims: [{ text: '苦难在书里是时间本身', materials: 3, omitted: 0 }],
      },
      {
        title: '叙述的克制',
        nodes: 1,
        materials: 0,
        omitted: 0,
        claims: [{ text: '不抒情才写得下去', materials: 0, omitted: 0 }],
      },
    ]);
  });
});
