/**
 * putIntoSummary — 把一批照片「放进总结页」（照片集页面工具条、总结页照片模块共用的入口）。
 *
 * 照片不复制：总结页里落一个照片模块（`reading-photos` 围栏），只记用了哪些照片、顺序、分组。
 * target 'new' = 在照片集所在主题下新建一篇总结，名字自动取「<照片集名> · 挑选」；传 rel = 追加到已有的那篇末尾
 * （开着编辑器就走编辑器事务，没开着写盘，同 citeTo.appendCiteToPage）。
 * 返回落到的总结页 rel，调用方据此开标签、播动效。
 */

import i18n from '@/i18n';
import { serializePhotoFence, type PhotoModuleAttrs } from '@reading/core/wikiPhotoFence';
import { createTopicOutput } from '@/services/topics/createOutput';
import { markUserEdit } from '@/services/wiki/pageAttribution';
import { readFile, writeFile } from '@/services/wiki/wikiService';
import { flashElement } from '@/services/wiki/citeTo';
import { openEditorsFor } from '@/components/wiki/citeSource';
import { useBookStore } from '@/stores/bookStore';
import { useWikiIndexStore } from '@/stores/wikiIndexStore';
import { useWikiStore } from '@/stores/wikiStore';

export interface PutPhotosArgs {
  albumId: string;
  photoIds: string[];
  /** 新建一篇，或追加到已有总结页的 rel */
  target: 'new' | { rel: string };
  /** 照片集所在主题（新建时用来定目录与页头 topic） */
  topicRel: string;
}

function moduleAttrs(albumId: string, photoIds: string[]): PhotoModuleAttrs {
  return { version: 1, album: albumId, since: Date.now(), photos: [...photoIds], groups: null, keep: [], layout: 'block', width: 100 };
}

export async function putPhotosIntoSummary({ albumId, photoIds, target, topicRel }: PutPhotosArgs): Promise<string> {
  const attrs = moduleAttrs(albumId, photoIds);
  const root = useWikiStore.getState().root;

  if (target === 'new') {
    if (!root) throw new Error(i18n.t('editor:cite.noWikiRoot'));
    const index = useWikiIndexStore.getState().index;
    const topic = index.byRel.get(topicRel);
    if (!topic) throw new Error(i18n.t('editor:cite.topicNotFound'));
    const album = useBookStore.getState().books.find(b => b.id === albumId);
    const taken = [...index.byRel.keys(), ...(useWikiStore.getState().tree ?? []).map(entry => entry.relPath)];
    const rel = await createTopicOutput(root, topic.title, taken, {
      // 文件名不许有路径分隔符：照片集名里的斜杠换成空格
      name: i18n.t('editor:photoModule.summaryName', { album: (album?.title ?? '').replace(/[\\/]/g, ' ').trim() }),
      body: `${serializePhotoFence(attrs)}\n`,
    });
    await useWikiStore.getState().refreshTree();
    await useWikiIndexStore.getState().refresh();
    return rel;
  }

  const { rel } = target;
  const editors = openEditorsFor(rel).filter(editor => !editor.isDestroyed && editor.isEditable);
  if (editors.length > 0) {
    for (const editor of editors) {
      const end = editor.state.doc.content.size;
      editor.chain().insertContentAt(end, { type: 'photoModule', attrs: { ...attrs } }).run();
      flashElement(editor.view.nodeDOM(end) as Element | null);
    }
    return rel;
  }
  if (!root) throw new Error(i18n.t('editor:cite.noWikiRoot'));
  const current = await readFile(root, rel);
  // 追加前确保以空行结束：不然围栏会粘到上一段上
  const content = `${current.replace(/\s*$/, '')}\n\n${serializePhotoFence(attrs)}\n`;
  await writeFile(root, rel, content);
  await markUserEdit(root, rel, content).catch(() => { /* 归属记不上不影响放进去 */ });
  useWikiStore.getState().noteExternalWrite(rel);
  await useWikiIndexStore.getState().refresh();
  return rel;
}
