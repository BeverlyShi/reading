// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { diffInline, plainTextOfJson, rewriteGist, tokenize } from '../reviewInlineDiff';

const ops = (a: string, b: string) => {
  const ta = tokenize(a);
  const tb = tokenize(b);
  return diffInline(ta, tb).map(op => (op.kind === 'equal'
    ? `=${ta.slice(...op.a).join('')}`
    : op.kind === 'delete' ? `-${ta.slice(...op.a).join('')}` : `+${tb.slice(...op.b).join('')}`));
};

describe('reviewInlineDiff', () => {
  it('切词：拉丁词成段、汉字一字一个', () => {
    expect(tokenize('支持 epub 文件')).toEqual(['支', '持', ' ', 'epub', ' ', '文', '件']);
  });

  it('只标改了的词', () => {
    expect(ops('包括 PDF、equb、图片', '包括 PDF、epub、图片')).toEqual(['=包括 PDF、', '-equb', '+epub', '=、图片']);
  });

  it('两处改动之间只隔一个字就并成一处', () => {
    expect(ops('甲乙丙丁戊己庚辛', '甲子丙寅戊己庚辛')).toEqual(['=甲', '-乙丙丁', '+子丙寅', '=戊己庚辛']);
  });

  it('改动占了大半段：整段删旧换新', () => {
    expect(ops('完全不同的一句话', '另外写了别的内容')).toEqual(['-完全不同的一句话', '+另外写了别的内容']);
  });

  it('摘要取第一处改动；纯文本没变返回 null', () => {
    expect(rewriteGist('支持 equb 格式', '支持 epub 格式')).toEqual({ removed: 'equb', added: 'epub' });
    expect(rewriteGist('一样', '一样')).toBeNull();
  });

  it('文档 JSON 的纯文本：块之间换行、链接取显示名', () => {
    const doc = {
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: '见 ' }, { type: 'wikiLink', attrs: { target: '页面', alias: null } }] },
        { type: 'paragraph', content: [{ type: 'text', text: '第二段' }] },
      ],
    };
    expect(plainTextOfJson(doc)).toBe('见 页面\n第二段');
  });
});
