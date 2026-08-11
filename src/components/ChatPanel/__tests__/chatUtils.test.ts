import { describe, it, expect } from 'vitest';
import {
  injectCitationMarkers,
  safeHostname,
  isOpenableUrl,
  environmentLabel,
  environmentChip,
  envDividerBefore,
  evidenceScopeLabel,
  formatMessageTime,
  panelSubtitle,
} from '../chatUtils';
import type { AIChatMessage, Citation, ResearchScope } from '@/services/aiChatService';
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

  // 杂交形态 [C:src_5]：归一化没接住时的最后一道 UI 兜底
  it('[C:src_N] 杂交标记被清掉，有无引用两条路径都不裸显', () => {
    const body = '结论如此[C:src_5]，另一条[C src_5]，还有[C5]。';

    expect(injectCitationMarkers(body, [mockCitation], undefined)).not.toContain('[C');
    expect(injectCitationMarkers(body, undefined, undefined)).not.toContain('[C');
  });

  it('兜底口径收窄，不误伤 [Chapter 3] 这类正常方括号文本', () => {
    const body = '见 [Chapter 3] 的论述。';

    expect(injectCitationMarkers(body, [mockCitation], undefined)).toContain('[Chapter 3]');
    expect(injectCitationMarkers(body, undefined, undefined)).toContain('[Chapter 3]');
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

/* ── 研究助手交互升级：环境 / 证据范围 / 消息 meta / 副标题 ── */

const scopeOf = (over: Partial<ResearchScope> = {}): ResearchScope => ({
  topicName: '行为经济学',
  projectId: 'p-1',
  books: [
    { id: 'b-1', title: '思考，快与慢', author: '卡尼曼' },
    { id: 'b-2', title: '助推', author: '塞勒' },
  ],
  focusBookId: null,
  ...over,
});

const citationOf = (over: Partial<Citation> = {}): Citation => ({
  no: 1,
  chunkIndex: 1,
  quote: '片段',
  text: '片段',
  jumpCfi: 'cfi:/1',
  highlightCfis: ['cfi:/1'],
  trust: 'trusted',
  ...over,
});

describe('environmentLabel', () => {
  it('scope 里有正在读的书 → 书名优先于主题名', () => {
    expect(environmentLabel(scopeOf({ focusBookId: 'b-2' }))).toBe('《助推》');
  });

  it('scope 但没打开书 → 主题名', () => {
    expect(environmentLabel(scopeOf())).toBe('行为经济学');
  });

  it('focusBookId 不在成员书里 → 回落主题名', () => {
    expect(environmentLabel(scopeOf({ focusBookId: 'b-404' }))).toBe('行为经济学');
  });

  it('无 scope 有书（阅读页左栏）→ 书名', () => {
    expect(environmentLabel(undefined, { title: '活着' })).toBe('《活着》');
  });

  it('都没有 → null（整行不渲染）', () => {
    expect(environmentLabel(undefined, { title: '' })).toBeNull();
    expect(environmentLabel()).toBeNull();
  });
});

describe('environmentChip', () => {
  it('主题里正在读某本书 → 主题名与书名同时给出（chip 两段都渲）', () => {
    expect(environmentChip(scopeOf({ focusBookId: 'b-2' }))).toEqual({ topic: '行为经济学', readingBook: '助推' });
  });

  it('主题但没打开书 → 只有主题名', () => {
    expect(environmentChip(scopeOf())).toEqual({ topic: '行为经济学' });
  });

  it('focusBookId 不在成员书里 → 只有主题名', () => {
    expect(environmentChip(scopeOf({ focusBookId: 'b-404' }))).toEqual({ topic: '行为经济学' });
  });

  it('无 scope 有书（阅读页）→ 退化为单段书名', () => {
    expect(environmentChip(undefined, { title: '活着' })).toEqual({ topic: '《活着》' });
  });

  it('都没有 → null（整行不渲染）', () => {
    expect(environmentChip(undefined, { title: '' })).toBeNull();
    expect(environmentChip()).toBeNull();
  });
});

describe('evidenceScopeLabel', () => {
  it('多本书去重后拼接', () => {
    const label = evidenceScopeLabel([
      citationOf({ no: 1, bookTitle: '助推' }),
      citationOf({ no: 2, bookTitle: '思考，快与慢' }),
      citationOf({ no: 3, bookTitle: '助推' }),
    ]);
    expect(label).toBe('《助推》+《思考，快与慢》');
  });

  it('单书情境无 bookTitle → 回落「本书」', () => {
    expect(evidenceScopeLabel([citationOf()])).toBe('本书');
  });

  it('有网页引用时尾随「+ 网页」', () => {
    const web: WebCitation[] = [{ id: 1, url: 'https://example.com', quote: 'q' }];
    expect(evidenceScopeLabel([citationOf({ bookTitle: '助推' })], web)).toBe('《助推》 + 网页');
    expect(evidenceScopeLabel([], web)).toBe('网页');
  });

  it('两者皆空 → null', () => {
    expect(evidenceScopeLabel()).toBeNull();
    expect(evidenceScopeLabel([], [])).toBeNull();
  });
});

describe('formatMessageTime', () => {
  it('同一天只给时分', () => {
    const ts = new Date(2026, 7, 11, 10, 24).getTime();
    const now = new Date(2026, 7, 11, 22, 0).getTime();
    expect(formatMessageTime(ts, now)).toBe('10:24');
  });

  it('跨天补上月日', () => {
    const ts = new Date(2026, 6, 3, 9, 5).getTime();
    const now = new Date(2026, 7, 11, 10, 0).getTime();
    expect(formatMessageTime(ts, now)).toBe('7月3日 09:05');
  });
});

describe('panelSubtitle', () => {
  it('闲置态区分冷启动与续聊', () => {
    expect(panelSubtitle('idle', false)).toBe('随时开始');
    expect(panelSubtitle('idle', true)).toBe('连续对话');
  });

  it('研究中带检索次数，零次时不显示计数', () => {
    expect(panelSubtitle('running', true)).toBe('研究中');
    expect(panelSubtitle('running', true, 3)).toBe('研究中 · 已检索 3 次');
  });

  it('本轮完成', () => {
    expect(panelSubtitle('done', true, 3)).toBe('研究完成');
  });
});

describe('envDividerBefore（B 块跨主题连续时间线）', () => {
  const msg = (id: string, role: 'user' | 'assistant', env?: string): AIChatMessage =>
    ({ id, role, content: id, createdAt: 0, ...(env ? { env } : {}) });

  it('同一环境连续提问：不出线', () => {
    const list = [msg('u1', 'user', '《活着》'), msg('a1', 'assistant'), msg('u2', 'user', '《活着》')];
    expect(envDividerBefore(list, 2)).toBeNull();
  });

  it('切了环境：在新提问之前给出新环境名', () => {
    const list = [msg('u1', 'user', '《活着》'), msg('a1', 'assistant'), msg('u2', 'user', '行为经济学')];
    expect(envDividerBefore(list, 2)).toBe('行为经济学');
  });

  it('第一条带 env 的消息不算切换（此前没有任何环境留痕）', () => {
    expect(envDividerBefore([msg('u1', 'user', '《活着》')], 0)).toBeNull();
  });

  it('env 为空一律不比较：旧消息（迁移前无留痕）不冒分隔线，也不打断新旧交界', () => {
    const list = [msg('u0', 'user'), msg('a0', 'assistant'), msg('u1', 'user', '《活着》')];
    expect(envDividerBefore(list, 0)).toBeNull();
    // 前面全是无 env 的旧消息 → 首次出现 env 不算切换
    expect(envDividerBefore(list, 2)).toBeNull();
    // 中间夹着无 env 的消息，比对对象是「上一条有 env 的消息」
    const mixed = [msg('u1', 'user', '《活着》'), msg('a1', 'assistant'), msg('u2', 'user', '主题甲')];
    expect(envDividerBefore(mixed, 2)).toBe('主题甲');
  });

  it('assistant 消息与越界下标不出线', () => {
    const list = [msg('u1', 'user', '《活着》'), msg('a1', 'assistant', '主题甲')];
    expect(envDividerBefore(list, 1)).toBeNull();
    expect(envDividerBefore(list, 9)).toBeNull();
  });

  it('连续两条 user 之间切环境：照样出线', () => {
    const list = [msg('u1', 'user', '《活着》'), msg('u2', 'user', '《置身事内》')];
    expect(envDividerBefore(list, 1)).toBe('《置身事内》');
  });
});
