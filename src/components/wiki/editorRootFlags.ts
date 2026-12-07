/**
 * editorRootFlags — 把「整篇里有没有某样东西」挂成编辑器根元素上的属性，给 CSS 用。
 *
 * 原先 CSS 直接写 `.ProseMirror:has(.selectedCell) ::selection`、`.ProseMirror:has([data-layout=left]) > p`：
 * 编辑器里每插入一个节点，浏览器都要重新判一次根上的 :has()，接着把根下面整篇（或整排子块）的样式作废重算——
 * 大页面打开时分帧续装正文，每续一段都整篇重算一遍样式；打字也一样。
 * 改成在这里按状态算好打成属性：属性值只在真变了的时候变，样式只在那时作废一次。
 */
import { Extension } from '@tiptap/react';
import { Plugin } from '@tiptap/pm/state';
import { CellSelection } from '@tiptap/pm/tables';
import type { Node as PMNode } from '@tiptap/pm/model';

const FLOATING_MODULES = new Set(['interactiveModule', 'photoModule']);

/** 正文顶层有没有靠左/靠右浮动的模块（模块只在顶层，见 wikiEditorExtensions 的 data-layout） */
const floatsByDoc = new WeakMap<PMNode, boolean>();

function hasFloatingModule(doc: PMNode): boolean {
  // attributes 每次视图更新都会调好几遍，同一份 doc 只扫一次
  const cached = floatsByDoc.get(doc);
  if (cached !== undefined) return cached;
  let found = false;
  doc.forEach(node => {
    if (!found && FLOATING_MODULES.has(node.type.name) && (node.attrs.layout === 'left' || node.attrs.layout === 'right')) found = true;
  });
  floatsByDoc.set(doc, found);
  return found;
}

export const EditorRootFlags = Extension.create({
  name: 'editorRootFlags',
  addProseMirrorPlugins() {
    return [new Plugin({
      props: {
        attributes: state => {
          const attrs: Record<string, string> = {};
          // 有浮动模块：正文块不加 content-visibility（被包含的段落不再绕着浮动排字，见 App.css）
          if (hasFloatingModule(state.doc)) attrs['data-floats'] = '';
          // 选中了一片格子：藏掉浏览器自己的文字选区高亮（见 App.css）
          if (state.selection instanceof CellSelection) attrs['data-cell-selection'] = '';
          return attrs;
        },
      },
    })];
  },
});
