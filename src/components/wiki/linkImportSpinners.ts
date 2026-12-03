/**
 * linkImportSpinners — 正在导入的网址，正文里每一处同网址链接后面跟一个小转圈（正文链接一键导入）
 *
 * 只是装饰，不进文档；转圈期间用户照常编辑。导入状态在 linkImportStore 里，
 * store 一变就给编辑器发一个只带标记的事务（不进历史、不改文档、不触发保存），装饰据此重算。
 */

import { Extension } from '@tiptap/react';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import type { Node as PMNode } from '@tiptap/pm/model';
import { findLinkRuns } from '@/services/wiki/linkImport';
import { busyLinkKeys, useLinkImportStore } from '@/stores/linkImportStore';

const spinnersKey = new PluginKey<DecorationSet>('linkImportSpinners');

const SVG_NS = 'http://www.w3.org/2000/svg';

/** lucide LoaderCircle 的造型（装饰是裸 DOM，取不到 React 图标），10px、链接蓝、减弱动态时不转 */
function spinner(): HTMLElement {
  const wrap = document.createElement('span');
  wrap.contentEditable = 'false';
  wrap.setAttribute('aria-hidden', 'true');
  wrap.dataset.linkImportSpinner = '';
  wrap.className = 'ml-0.5 inline-flex align-middle text-link';
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('class', 'lucide size-2.5 motion-safe:animate-spin');
  const path = document.createElementNS(SVG_NS, 'path');
  path.setAttribute('d', 'M21 12a9 9 0 1 1-6.219-8.56');
  svg.appendChild(path);
  wrap.appendChild(svg);
  return wrap;
}

function build(doc: PMNode): DecorationSet {
  const keys = busyLinkKeys(useLinkImportStore.getState().jobs);
  if (keys.size === 0) return DecorationSet.empty;
  const decorations: Decoration[] = [];
  for (const key of keys) {
    for (const run of findLinkRuns(doc, key)) {
      decorations.push(Decoration.widget(run.to, spinner, { side: -1, key: `link-import:${key}:${run.to}` }));
    }
  }
  return DecorationSet.create(doc, decorations);
}

export const LinkImportSpinners = Extension.create({
  name: 'linkImportSpinners',
  addProseMirrorPlugins() {
    return [
      new Plugin<DecorationSet>({
        key: spinnersKey,
        state: {
          init: (_, state) => build(state.doc),
          apply: (tr, old) => (tr.docChanged || tr.getMeta(spinnersKey) ? build(tr.doc) : old),
        },
        props: {
          decorations: state => spinnersKey.getState(state),
        },
        view: view => {
          const unsubscribe = useLinkImportStore.subscribe((next, prev) => {
            if (next.jobs === prev.jobs) return;
            view.dispatch(view.state.tr.setMeta(spinnersKey, true).setMeta('addToHistory', false));
          });
          return { destroy: unsubscribe };
        },
      }),
    ];
  },
});
