/**
 * listKeys — 列表里的 Tab / Shift+Tab / 行首退格（对齐 Google Docs、Notion）
 *
 * - Tab 缩进一层、Shift+Tab 退一层。官方 ListItem 缩不进去（比如第一项前面没有可挂靠的项）
 *   时返回 false，浏览器接着把焦点跳出正文；这里在列表里一律吞掉 Tab，缩不了就原地不动。
 * - 一项开头按退格：往外退一层，最外层变回正文（与原型验收的手感一致）。
 * - 空项按回车退一层、最外层变回正文，官方 splitListItem 已经是这样，不用管。
 *
 * 不在列表里时不接手（返回 false），表格的 Tab 跳格等照旧。本扩展只是编辑行为，
 * 不进 markdownRoundtrip 的 wikiMarkdownExtensions。
 */

import { Extension, type Editor } from '@tiptap/react';

function itemType(editor: Editor): 'taskItem' | 'listItem' | null {
  if (editor.isActive('taskItem')) return 'taskItem';
  if (editor.isActive('listItem')) return 'listItem';
  return null;
}

export const ListKeys = Extension.create({
  name: 'listKeys',
  // 排在官方 ListItem / ListKeymap 前面
  priority: 1000,

  addKeyboardShortcuts() {
    return {
      Tab: ({ editor }) => {
        const type = itemType(editor);
        if (!type) return false;
        editor.commands.sinkListItem(type);
        return true;
      },
      'Shift-Tab': ({ editor }) => {
        const type = itemType(editor);
        if (!type) return false;
        editor.commands.liftListItem(type);
        return true;
      },
      Backspace: ({ editor }) => {
        const type = itemType(editor);
        const { $from, empty } = editor.state.selection;
        if (!type || !empty || $from.parentOffset !== 0) return false;
        // 只认「这一项的第一段开头」；项里的第二段开头照旧并回上一段
        const item = $from.node($from.depth - 1);
        if (item.type.name !== type || $from.index($from.depth - 1) !== 0) return false;
        return editor.commands.liftListItem(type);
      },
    };
  },
});
