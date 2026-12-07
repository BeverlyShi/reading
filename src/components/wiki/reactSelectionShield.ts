/**
 * reactSelectionShield — 别让 React 每次提交都把整篇正文走一遍。
 *
 * React 每次提交（commitBeforeMutationEffects → getSelectionInformation）都会看一眼当前焦点：
 * 焦点若在 contenteditable="true" 的元素上，它要把选区换算成「从开头数第几个字」，
 * 办法是从该元素起深度优先走完整棵 DOM 子树（getOffsets）。光标在编辑器里时，
 * App 里任何一处 React 更新（存盘状态、文档卡片、大纲……）都要把整篇正文的几千个节点走一遍：
 * 200 节的页面每次提交 3–5ms，打字时一键往往碰上好几次提交。
 *
 * React 存这份选区只为了提交后「焦点被挪走了再放回来」时还原光标；编辑器里的 DOM 归 ProseMirror 管，
 * 选区也由它自己维护，用不着 React 代劳。所以在编辑器根元素上把 contentEditable 读成 'inherit'
 * （React 只认 'true'），React 便跳过这一步。只遮 JS 属性读值：属性本身（contenteditable="true"）、
 * isContentEditable、浏览器的编辑行为都不受影响；ProseMirror 写它时照常落到属性上。
 */
import { Extension } from '@tiptap/react';
import { Plugin } from '@tiptap/pm/state';

const SHIELD = {
  configurable: true,
  get(this: HTMLElement) {
    return this.isContentEditable ? 'inherit' : 'false';
  },
  set(this: HTMLElement, value: string) {
    this.setAttribute('contenteditable', String(value));
  },
} satisfies PropertyDescriptor;

export const ReactSelectionShield = Extension.create({
  name: 'reactSelectionShield',
  addProseMirrorPlugins() {
    return [new Plugin({
      view: view => {
        const dom = view.dom as HTMLElement;
        Object.defineProperty(dom, 'contentEditable', SHIELD);
        return { destroy: () => { delete (dom as { contentEditable?: string }).contentEditable; } };
      },
    })];
  },
});
