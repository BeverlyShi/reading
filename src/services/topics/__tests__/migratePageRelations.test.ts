/**
 * migratePageRelations.test.ts — 正文末尾「相关」一行的写法（内容总结迁移还在用）。
 * 存量「页头去掉页面关系」迁移已搬进知识库服务，用例在 packages/core/src/service/migrations/__tests__/。
 */
import { describe, expect, it } from 'vitest';
import i18n from '@/i18n';
import { parseNativeTopic, serializeNativeTopic } from '@/services/wiki/nativeTopic';
import { withRelatedLine } from '../migratePageRelations';

describe('withRelatedLine', () => {
  it('Markdown：正文末尾空一行补「相关」，名字去掉 [[ ]] 与别名并去重；没有名字原样返回', () => {
    expect(withRelatedLine('---\n---\n\n正文\n\n\n', ['甲', '[[乙|别名]]', '甲'])).toBe('---\n---\n\n正文\n\n相关：[[甲]]、[[乙]]\n');
    expect(withRelatedLine('正文\n', [])).toBe('正文\n');
  });

  it('英文界面写 Related', async () => {
    await i18n.changeLanguage('en');
    try {
      expect(withRelatedLine('正文', ['A', 'B'])).toBe('正文\n\nRelated: [[A]], [[B]]\n');
    } finally {
      await i18n.changeLanguage('zh');
    }
  });

  it('原生主题文件：追加成文档末尾一段，空文档里替掉那个空段落', () => {
    const doc = serializeNativeTopic({ format: 'reading-topic', version: 1, head: '---\n---\n', doc: { type: 'doc', content: [{ type: 'paragraph' }] } });
    const next = parseNativeTopic(withRelatedLine(doc, ['久期']))!;
    expect(next.doc.content).toHaveLength(1);
    expect(JSON.stringify(next.doc.content)).toContain('久期');
  });
});
