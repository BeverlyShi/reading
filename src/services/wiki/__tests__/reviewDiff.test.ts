// @vitest-environment node
/**
 * reviewDiff.test.ts — 段落级 diff 的三种条目与锚点（问题导向知识库 · 批 4a）
 */
import { describe, it, expect } from 'vitest';
import { diffContent } from '../reviewDiff';

const brief = (snapshot: string, current: string) =>
  diffContent(snapshot, current).map(c => ({
    kind: c.kind,
    oldText: c.oldText,
    newText: c.newText,
    anchorIndex: c.anchorIndex,
  }));

describe('diffContent 条目判定', () => {
  it('一段被改写：删 + 增配成 rewritten', () => {
    expect(brief('一\n\n二\n\n三\n', '一\n\n二改了\n\n三\n')).toEqual([
      { kind: 'rewritten', oldText: '二', newText: '二改了', anchorIndex: 1 },
    ]);
  });

  it('新增一段：anchorIndex 是它在当前内容里的位置', () => {
    expect(brief('一\n\n三\n', '一\n\n二\n\n三\n')).toEqual([
      { kind: 'added', oldText: undefined, newText: '二', anchorIndex: 1 },
    ]);
  });

  it('删掉一段：anchorIndex 是它该插回去的位置', () => {
    expect(brief('一\n\n二\n\n三\n', '一\n\n三\n')).toEqual([
      { kind: 'removed', oldText: '二', newText: undefined, anchorIndex: 1 },
    ]);
  });

  it('同一处删 2 增 1：一条 rewritten + 一条 removed', () => {
    expect(brief('一\n\n二\n\n三\n\n四\n', '一\n\n改\n\n四\n')).toEqual([
      { kind: 'rewritten', oldText: '二', newText: '改', anchorIndex: 1 },
      { kind: 'removed', oldText: '三', newText: undefined, anchorIndex: 2 },
    ]);
  });

  it('同一处删 1 增 2：一条 rewritten + 一条 added', () => {
    expect(brief('一\n\n二\n\n四\n', '一\n\n改\n\n加\n\n四\n')).toEqual([
      { kind: 'rewritten', oldText: '二', newText: '改', anchorIndex: 1 },
      { kind: 'added', oldText: undefined, newText: '加', anchorIndex: 2 },
    ]);
  });

  it('隔着没动的段落不配对：各是各的', () => {
    const changes = brief('一\n\n二\n\n三\n', '新头\n\n二\n\n三\n\n新尾\n');
    expect(changes).toEqual([
      { kind: 'rewritten', oldText: '一', newText: '新头', anchorIndex: 0 },
      { kind: 'added', oldText: undefined, newText: '新尾', anchorIndex: 3 },
    ]);
  });

  it('文末追加：anchorIndex 落在最后一块之后', () => {
    expect(brief('一\n', '一\n\n二\n')).toEqual([
      { kind: 'added', oldText: undefined, newText: '二', anchorIndex: 1 },
    ]);
  });

  it('删掉最后一段：anchorIndex 等于当前块数', () => {
    expect(brief('一\n\n二\n', '一\n')).toEqual([
      { kind: 'removed', oldText: '二', newText: undefined, anchorIndex: 1 },
    ]);
  });

  it('没改动就没条目；纯空行差异也不算改动', () => {
    expect(brief('一\n\n二\n', '一\n\n二\n')).toEqual([]);
    expect(brief('一\n\n二\n', '一\n\n\n\n二')).toEqual([]);
  });

  it('页头改动打 isFrontmatter 标', () => {
    const changes = diffContent(
      '---\nstatus: 未解答\n---\n\n正文\n',
      '---\nstatus: 已回答\n---\n\n正文\n',
    );
    expect(changes).toHaveLength(1);
    expect(changes[0].kind).toBe('rewritten');
    expect(changes[0].isFrontmatter).toBe(true);
  });

  it('正文改动不打 isFrontmatter 标', () => {
    const changes = diffContent('---\na: 1\n---\n\n正文\n', '---\na: 1\n---\n\n正文改了\n');
    expect(changes[0].isFrontmatter).toBe(false);
  });

  it('代码块整体当一条改动', () => {
    const changes = brief('说明\n\n```js\na\n```\n', '说明\n\n```js\nb\n```\n');
    expect(changes).toEqual([
      { kind: 'rewritten', oldText: '```js\na\n```', newText: '```js\nb\n```', anchorIndex: 1 },
    ]);
  });

  it('中文与 emoji 逐块比较', () => {
    expect(brief('第一段 🚀\n\n第二段 ✅\n', '第一段 🚀\n\n第二段 😀\n')).toEqual([
      { kind: 'rewritten', oldText: '第二段 ✅', newText: '第二段 😀', anchorIndex: 1 },
    ]);
  });

  it('快照为空：整篇都是新增', () => {
    expect(brief('', '一\n\n二\n')).toEqual([
      { kind: 'added', oldText: undefined, newText: '一', anchorIndex: 0 },
      { kind: 'added', oldText: undefined, newText: '二', anchorIndex: 1 },
    ]);
  });

  it('当前为空：整篇都是删除', () => {
    expect(brief('一\n\n二\n', '')).toEqual([
      { kind: 'removed', oldText: '一', newText: undefined, anchorIndex: 0 },
      { kind: 'removed', oldText: '二', newText: undefined, anchorIndex: 0 },
    ]);
  });

  it('id 同一轮内稳定且互不相同', () => {
    const a = diffContent('一\n\n二\n', '一改\n\n二\n\n三\n');
    const b = diffContent('一\n\n二\n', '一改\n\n二\n\n三\n');
    expect(a.map(c => c.id)).toEqual(b.map(c => c.id));
    expect(new Set(a.map(c => c.id)).size).toBe(a.length);
  });
});
