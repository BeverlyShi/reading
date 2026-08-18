/**
 * ui-outline.js — 中栏大纲视图：缩进树 + 材料块
 *
 * 节点行 = 判断句标题（可折叠、双击行内编辑）；块列表挂在节点行下，点击展开全文与来源。
 */

import { el, clear } from './dom.js';
import { childrenOf, rootsOf, ROLE_LABEL, FORM_LABEL } from './outline-ops.js';

const openBlocks = new Set();

function blockRow(block, ctx) {
  const open = openBlocks.has(block.id);
  const row = el('div', {
    class: `block-row${open ? ' open' : ''}`,
    onclick: () => {
      if (openBlocks.has(block.id)) openBlocks.delete(block.id); else openBlocks.add(block.id);
      ctx.rerender();
    },
  }, [
    el('span', { class: 'tag-role', 'data-role': block.role, text: ROLE_LABEL[block.role] || block.role }),
    el('span', { class: 'tag-form', 'data-form': block.form, text: FORM_LABEL[block.form] || block.form }),
    el('span', { class: 'block-text', text: block.content }),
  ]);
  if (!open) return [row];
  return [
    row,
    el('div', { class: 'block-source' }, [
      el('div', { text: block.form === 'verbatim' ? `原文句：${block.source || '（未给）'}` : `依据：${block.source || '（未给）'}` }),
    ]),
  ];
}

function nodeView(outline, node, ctx) {
  const kids = childrenOf(outline, node.id);
  const collapsed = ctx.collapsed.has(node.id);

  const titleEl = el('span', {
    class: 'node-title',
    text: node.title,
    title: '双击编辑',
    ondblclick: () => {
      const input = el('input', { class: 'title-input', type: 'text', value: node.title });
      let committed = false;
      const commit = () => {
        if (committed) return;
        committed = true;
        const v = input.value.trim();
        if (v && v !== node.title) ctx.onRename(node.id, v);
        else ctx.rerender();
      };
      input.addEventListener('blur', commit);
      input.addEventListener('keydown', e => {
        if (e.key === 'Enter') input.blur();
        if (e.key === 'Escape') { input.value = node.title; input.blur(); }
      });
      titleEl.replaceWith(input);
      input.focus();
      input.select();
    },
  });

  const row = el('div', { class: 'node-row' }, [
    el('span', {
      class: `caret${kids.length ? '' : ' leaf'}`,
      text: collapsed ? '▶' : '▼',
      onclick: () => {
        if (collapsed) ctx.collapsed.delete(node.id); else ctx.collapsed.add(node.id);
        ctx.rerender();
      },
    }),
    el('span', { class: 'node-alias', text: node.id }),
    titleEl,
    node.flags.isNew ? el('span', { class: 'badge-new', text: '新' }) : null,
    node.flags.userEdited ? el('span', { class: 'badge-edit', text: '✎', title: '用户手改过' }) : null,
  ]);

  const parts = [row];
  if (node.blocks.length > 0 && !collapsed) {
    parts.push(el('div', { class: 'blocks' }, node.blocks.flatMap(b => blockRow(b, ctx))));
  }
  if (kids.length > 0 && !collapsed) {
    parts.push(el('div', { class: 'node-children' }, kids.map(k => nodeView(outline, k, ctx))));
  }
  return el('div', { class: 'node' }, parts);
}

export function renderOutline(container, outline, ctx) {
  clear(container);
  const roots = rootsOf(outline);
  if (roots.length === 0) {
    container.append(el('div', { class: 'empty-hint', text: '大纲为空。左栏选一段原料，点「提炼进大纲」。' }));
    return;
  }
  roots.forEach((root, i) => {
    container.append(el('div', { class: 'island' }, [
      el('div', { class: 'island-head', text: `岛 ${i + 1}` }),
      nodeView(outline, root, ctx),
    ]));
  });
}
