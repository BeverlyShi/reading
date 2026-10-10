/**
 * citeTo — 把一块引用落进某篇总结（选区工具栏的「引用」）
 *
 * 有引用会话（选取态，见 citeStore）就直接插进会话的那篇、插在它的光标处；
 * 没有会话时由「引用到…」菜单选一篇：追加到它的末尾，或新建一篇总结并以这块开头。
 *
 * 追加的那篇可能正开着编辑（标签里、另一栏里）：直接写盘会被那只编辑器随后的自动保存冲掉，
 * 所以开着就走编辑器的事务插到文末，由它自己落盘；没开着才读盘、追加、写回、记归属、
 * 通知开着的只读视图重读（同 citeSource 的两条路）。
 */

import type { JSONContent } from '@tiptap/react';
import { toast } from 'sonner';
import i18n from '@/i18n';
import { createTopicOutput } from '@/services/topics/createOutput';
import { docToMarkdown } from '@/services/wiki/markdownRoundtrip';
import { markUserEdit } from '@/services/wiki/pageAttribution';
import { readFile, writeFile } from '@/services/wiki/wikiService';
import { openEditorsFor } from '@/components/wiki/citeSource';
import { useCiteStore } from '@/stores/citeStore';
import { useWikiIndexStore } from '@/stores/wikiIndexStore';
import { useWikiStore } from '@/stores/wikiStore';

/** 刚落下的引用块闪一下淡蓝（见 App.css 的 .cite-flash） */
export function flashElement(el: Element | null | undefined): void {
  if (!(el instanceof HTMLElement)) return;
  el.classList.remove('cite-flash');
  // 同一块连着闪两次要重启动画：读一次布局把移除落实
  void el.offsetWidth;
  el.classList.add('cite-flash');
  window.setTimeout(() => el.classList.remove('cite-flash'), 1000);
}

/**
 * 有会话就插进会话那一篇，返回 true（已处理）；没有会话返回 false，调用方弹「引用到…」菜单。
 * sourceRel 是这块出自哪一页：不许把正在写的那篇引回它自己。
 */
export function citeIntoSession(node: JSONContent, sourceRel?: string): boolean {
  const { session, finish } = useCiteStore.getState();
  if (!session) return false;
  if (sourceRel && sourceRel === session.targetRel) {
    toast(i18n.t('editor:cite.selfReference'));
    return true;
  }
  if (!session.insert(node)) {
    toast.error(i18n.t('editor:cite.targetClosed'));
    finish();
  }
  return true;
}

/** 引用块序列化成 markdown：追加到盘上那一篇的末尾、新建总结的正文都用它 */
function nodeMarkdown(node: JSONContent): string {
  return docToMarkdown({ type: 'doc', content: [node] }).trim();
}

/** 追加到一篇总结的末尾；开着就走编辑器，没开着写盘 */
export async function appendCiteToPage(rel: string, node: JSONContent): Promise<void> {
  const editors = openEditorsFor(rel).filter(editor => !editor.isDestroyed && editor.isEditable);
  if (editors.length > 0) {
    for (const editor of editors) {
      const end = editor.state.doc.content.size;
      editor.chain().insertContentAt(end, node).run();
      flashElement(editor.view.nodeDOM(end) as Element | null);
    }
    return;
  }
  const root = useWikiStore.getState().root;
  if (!root) throw new Error(i18n.t('editor:cite.noWikiRoot'));
  const current = await readFile(root, rel);
  // 追加前确保以空行结束：不然引用块会粘到上一段上
  const content = `${current.replace(/\s*$/, '')}\n\n${nodeMarkdown(node)}\n`;
  await writeFile(root, rel, content);
  await markUserEdit(root, rel, content).catch(() => { /* 归属记不上不影响引用 */ });
  useWikiStore.getState().noteExternalWrite(rel);
  await useWikiIndexStore.getState().refresh();
}

/** 在这个主题下新建一篇总结、以这块引用开头；返回新总结的 rel */
export async function createSummaryWithCite(topicRel: string, node: JSONContent): Promise<string> {
  const root = useWikiStore.getState().root;
  if (!root) throw new Error(i18n.t('editor:cite.noWikiRoot'));
  const index = useWikiIndexStore.getState().index;
  const topic = index.byRel.get(topicRel);
  if (!topic) throw new Error(i18n.t('editor:cite.topicNotFound'));
  const taken = [...index.byRel.keys(), ...(useWikiStore.getState().tree ?? []).map(entry => entry.relPath)];
  const rel = await createTopicOutput(root, topic.title, taken, { body: `${nodeMarkdown(node)}\n` });
  await useWikiStore.getState().refreshTree();
  await useWikiIndexStore.getState().refresh();
  return rel;
}
