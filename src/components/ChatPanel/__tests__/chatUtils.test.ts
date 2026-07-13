import { describe, it, expect } from 'vitest';
import { injectCitationMarkers, safeHostname, isOpenableUrl } from '../chatUtils';
import type { Citation } from '@/services/aiChatService';
import type { WebCitation } from '@/services/citationLocator';

describe('injectCitationMarkers (BEV-329 PR2)', () => {
  const mockCitation: Citation = {
    no: 1,
    evidenceId: 1,
    chunkIndex: 5,
    quote: '引文片段',
    text: '引文片段',
    jumpCfi: 'cfi:/path',
    highlightCfis: ['cfi:/path'],
    trust: 'trusted',
  };

  const mockWebCitation: WebCitation = {
    id: 1,
    url: 'https://example.com',
    quote: '网页引文',
  };

  it('纯 E 路径不应改变（回归）', () => {
    const body = '这是[E1]的引文。';
    const result = injectCitationMarkers(body, [mockCitation], undefined);

    expect(result).toContain('<sup data-cite="1">E1</sup>');
  });

  it('合法 W 标记应转为 sup', () => {
    const body = '这是[W1]的网页引文。';
    const result = injectCitationMarkers(body, undefined, [mockWebCitation]);

    expect(result).toContain('<sup data-cite-w="1">W1</sup>');
  });

  it('非法 W 标记应被剥除', () => {
    const body = '这是[W999]的未知引用。';
    const result = injectCitationMarkers(body, undefined, [mockWebCitation]);

    // W999 不存在，应被删除
    expect(result).not.toContain('[W999]');
    expect(result).not.toContain('<sup');
  });

  it('E 和 W 混排应正确处理', () => {
    const body = '[E1]和[W1]混在一起。';
    const result = injectCitationMarkers(body, [mockCitation], [mockWebCitation]);

    expect(result).toContain('<sup data-cite="1">E1</sup>');
    expect(result).toContain('<sup data-cite-w="1">W1</sup>');
  });

  it('无引用时应删除所有标记', () => {
    const body = '带有[段落3]和[E1]和[W1]的文本。';
    const result = injectCitationMarkers(body, undefined, undefined);

    expect(result).not.toContain('[段落');
    expect(result).not.toContain('[E');
    expect(result).not.toContain('[W');
  });

  it('应保持换行和 Markdown 结构', () => {
    const body = '第一段\n\n- 列表项1\n- [E1]列表项2\n\n第二段';
    const result = injectCitationMarkers(body, [mockCitation], undefined);

    // 换行应保持
    expect(result).toContain('\n\n');
    expect(result).toContain('- ');
  });

  it('多行列表中的引用应正确处理', () => {
    const body = `
1. 第一项
2. [W1]第二项
3. 第三项
`.trim();
    const result = injectCitationMarkers(body, undefined, [mockWebCitation]);

    expect(result).toContain('1. ');
    expect(result).toContain('<sup data-cite-w="1">W1</sup>');
    expect(result).toContain('3. ');
  });
});

describe('URL 安全工具 (BEV-329 PR2)', () => {
  describe('safeHostname', () => {
    it('正常 URL 应返回域名', () => {
      expect(safeHostname('https://example.com/path?q=1')).toBe('example.com');
    });

    it('畸形 URL 不应抛异常，返回原串截断', () => {
      expect(safeHostname('不是url')).toBe('不是url');
      expect(safeHostname('')).toBe('');
      const long = 'x'.repeat(100);
      expect(safeHostname(long)).toBe('x'.repeat(50));
    });
  });

  describe('isOpenableUrl', () => {
    it('http/https 应放行', () => {
      expect(isOpenableUrl('https://example.com')).toBe(true);
      expect(isOpenableUrl('http://example.com/a')).toBe(true);
    });

    it('危险协议应拒绝', () => {
      expect(isOpenableUrl('javascript:alert(1)')).toBe(false);
      // eslint-disable-next-line no-script-url
      expect(isOpenableUrl('data:text/html,<script>alert(1)</script>')).toBe(false);
      expect(isOpenableUrl('file:///etc/passwd')).toBe(false);
    });

    it('畸形 URL 应拒绝且不抛异常', () => {
      expect(isOpenableUrl('不是url')).toBe(false);
      expect(isOpenableUrl('')).toBe(false);
    });
  });
});
