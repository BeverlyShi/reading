/**
 * outlineCardContent.test.ts — 观点 → 卡片正文的生成器（提炼到画布 · 批 3）
 *
 * 纯函数，无桩件。覆盖：
 *   AC-分段：body 按空行分段，段内换行走 hardBreak。
 *   AC-材料：材料是普通阐释正文，出处另起一行且可选。
 *   AC-出处两态：chunk 锚的出处行带 sourceRef mark（画布点得动），自由出处是纯文字。
 *   AC-空卡：什么都没有也要是一份合法文档（一个空段落）。
 */
import { describe, it, expect } from 'vitest';
import { SOURCE_REF_MARK, buildClaimDoc, type MaterialContent } from '../outline/cardContent';

const chunkMaterial: MaterialContent = {
  text: '习惯是复利的。',
  sourceKind: 'chunk',
  sourceChunkId: 'pc-1',
  sourceLabel: '《掌控习惯》· 第一章',
};

const freeMaterial: MaterialContent = {
  text: '播客里提过同一个说法。',
  sourceKind: 'free',
  sourceChunkId: null,
  sourceLabel: 'https://example.com/ep-12',
};

const unsourcedMaterial: MaterialContent = {
  text: '这是讨论中形成的具体机制说明。',
  sourceKind: null,
  sourceChunkId: null,
  sourceLabel: '',
};

describe('buildClaimDoc', () => {
  it('AC-分段：空行分段，段内换行成 hardBreak', () => {
    const doc = buildClaimDoc({ text: '观点句', body: '第一段\n还在第一段\n\n第二段' }, []);

    expect(doc.type).toBe('doc');
    expect(doc.content).toHaveLength(2);
    expect(doc.content?.[0]).toEqual({
      type: 'paragraph',
      content: [
        { type: 'text', text: '第一段' },
        { type: 'hardBreak' },
        { type: 'text', text: '还在第一段' },
      ],
    });
    expect(doc.content?.[1].content?.[0]).toEqual({ type: 'text', text: '第二段' });
  });

  it('AC-材料：正文和材料都是普通段落，材料出处另起一行', () => {
    const doc = buildClaimDoc({ text: '观点句', body: '正文' }, [chunkMaterial, freeMaterial]);

    expect(doc.content?.map(n => n.type)).toEqual([
      'paragraph', 'paragraph', 'paragraph', 'paragraph', 'paragraph',
    ]);
    expect(doc.content?.[1].content?.[0].text).toBe('习惯是复利的。');
    expect(doc.content?.[2].content?.[0].text).toBe('出处：《掌控习惯》· 第一章');
  });

  it('AC-出处两态：库内锚打 sourceRef，自由出处是纯文字', () => {
    const doc = buildClaimDoc({ text: '观点句', body: null }, [chunkMaterial, freeMaterial]);

    const anchored = doc.content?.[1].content?.[0];
    expect(anchored?.marks).toEqual([{ type: SOURCE_REF_MARK, attrs: { chunkId: 'pc-1' } }]);

    const free = doc.content?.[3].content?.[0];
    expect(free?.marks).toBeUndefined();
    expect(free?.text).toBe('出处：https://example.com/ep-12');
  });

  it('AC-无出处材料：只生成阐释正文，不补空出处行', () => {
    const doc = buildClaimDoc({ text: '观点句', body: null }, [unsourcedMaterial]);
    expect(doc.content).toEqual([{
      type: 'paragraph',
      content: [{ type: 'text', text: '这是讨论中形成的具体机制说明。' }],
    }]);
  });

  it('AC-空卡：没正文没材料也是一份合法文档', () => {
    expect(buildClaimDoc({ text: '观点句', body: '  ' }, [])).toEqual({
      type: 'doc',
      content: [{ type: 'paragraph' }],
    });
  });
});
