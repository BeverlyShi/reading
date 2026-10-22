/**
 * slashMenu.test.ts — `/` 块菜单的候选与插入结果（wiki 编辑器 · 输出 tab 共用）
 *
 * 两件事值得钉：一是搜得到——中文、英文、拼音首字母三种打法都得命中，且前缀命中排在前面；
 * 二是插进去的块序列化出来是规范 markdown，磁盘上仍是一份能被别的工具读懂的文本。
 */
import { describe, it, expect } from 'vitest';
import { Editor } from '@tiptap/react';
import { allowSlashAt, filterSlashItems } from '@/components/wiki/slashMenu';
import { wikiEditorExtensions } from '@/components/wiki/wikiEditorExtensions';
import { docToMarkdown, markdownToDoc } from '@/services/wiki/markdownRoundtrip';

describe('/ 菜单候选', () => {
  it('空查询给全部：输出文档与 wiki 页面的候选一样，都有「引用」和「标题 1」', () => {
    const wiki = filterSlashItems('', 'wiki').map(i => i.id);
    const output = filterSlashItems('', 'output').map(i => i.id);
    expect(output).toEqual(wiki);
    expect(output).toContain('cite');
    expect(output).toContain('heading1');
  });

  it('英文缩写命中标题', () => {
    expect(filterSlashItems('bt', 'output').map(i => i.id)).toEqual(['heading1', 'heading2', 'heading3']);
  });

  it('中文命中表格', () => {
    expect(filterSlashItems('表格', 'wiki').map(i => i.id)).toEqual(['table']);
  });

  it('拼音首字母命中分割线', () => {
    expect(filterSlashItems('fgx', 'wiki').map(i => i.id)).toEqual(['horizontalRule']);
  });

  it('前缀命中排在中间命中之前', () => {
    // 「无序列表」有关键词 `列表`（前缀命中），另两个只有标题里带（中间命中）
    expect(filterSlashItems('列表', 'wiki').map(i => i.id)).toEqual(['bulletList', 'orderedList', 'taskList']);
  });

  it('光标在有序列表里不出「自定义模块」（有序列表项里的模块存不回 Markdown），别处照出', () => {
    expect(filterSlashItems('', 'wiki').map(i => i.id)).toContain('interactiveModule');
    expect(filterSlashItems('', 'wiki', { inOrderedList: false }).map(i => i.id)).toContain('interactiveModule');
    const inOrdered = filterSlashItems('', 'wiki', { inOrderedList: true }).map(i => i.id);
    expect(inOrdered).not.toContain('interactiveModule');
    expect(inOrdered).toContain('table');
    expect(filterSlashItems('交互', 'output', { inOrderedList: true })).toEqual([]);
  });

  it('没匹配就是空', () => {
    expect(filterSlashItems('不存在的块', 'wiki')).toEqual([]);
  });
});

/**
 * 在一个空段落里跑一项，返回序列化后的 markdown。
 * 与新建页面共用 markdownToDoc('') 的初始化路径，空正文也要能执行格式命令。
 */
function runItem(id: string, typed: string): string {
  const item = filterSlashItems(typed, 'output').find(i => i.id === id);
  if (!item) throw new Error(`没有这一项：${id}`);
  const editor = new Editor({
    extensions: wikiEditorExtensions,
    content: markdownToDoc(''),
  });
  try {
    const { from } = editor.state.selection;
    item.run(editor, { from, to: from }, { requestCite: () => {} });
    return docToMarkdown(editor.getJSON());
  } finally {
    editor.destroy();
  }
}

describe('/ 菜单插入结果', () => {
  it('表格插出来是规范的三行三列', () => {
    expect(runItem('table', '表格')).toBe('|  |  |  |\n| --- | --- | --- |\n|  |  |  |\n|  |  |  |');
  });

  it('待办列表插出来是 markdown 的复选框写法', () => {
    expect(runItem('taskList', '待办')).toBe('- [ ]');
  });

  it('公式块插出来是空的 `$$` 包裹', () => {
    expect(runItem('mathBlock', '公式')).toBe('$$\n\n$$');
  });
});

describe('/ 菜单触发位置', () => {
  // 段落 `a b`：正文 1..4；代码块紧随其后，正文 6..8
  const doc = {
    type: 'doc',
    content: [
      { type: 'paragraph', content: [{ type: 'text', text: 'a b' }] },
      { type: 'codeBlock', content: [{ type: 'text', text: 'ab' }] },
    ],
  };

  function at(pos: number): boolean {
    const editor = new Editor({ extensions: wikiEditorExtensions, content: doc });
    try {
      return allowSlashAt(editor.state, pos);
    } finally {
      editor.destroy();
    }
  }

  it('行首和空格后都能弹', () => {
    expect(at(1)).toBe(true);
    expect(at(3)).toBe(true);
  });

  it('紧贴文字不弹', () => {
    expect(at(2)).toBe(false);
  });

  it('代码块里一律不弹', () => {
    // 代码块里的 `/` 是代码本身：行首那个也不该被当成命令
    expect(at(6)).toBe(false);
    expect(at(8)).toBe(false);
  });
});
