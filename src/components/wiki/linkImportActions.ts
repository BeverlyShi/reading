/**
 * linkImportActions — 悬停卡上两个按钮背后的动作（正文链接一键导入，2026-12-02）
 *
 * 「导入到本主题」：走现有的网址导入（bookStore.importBooks，按网址识别网页 / YouTube / X / PDF，查重同导入弹窗），
 *   落点是这一页所在的文件夹；成功后把这一页里**当时还在的**同一网址链接全部换成指向导入的那份资料。
 * 「链接到已收录的这篇」：不导入、不挪动，直接换链接。
 *
 * 换链接分两条路（同 citeSource 的口径）：
 * ① 这一页开着可编辑的编辑器 → 每只各走一个事务（⌘Z 能撤），随自动保存落盘，自动保存会 markUserEdit，不进审查；
 * ② 没开着 → 现读文件、换掉、写回，再 markUserEdit——这是用户自己在这一页点的，不能被对账当成外部改动出批注卡。
 * toast 的「撤销」只把链接换回原网址，导入的那份资料留着。
 */

import type { Editor } from '@tiptap/react';
import { toast } from 'sonner';
import i18n from '@/i18n';
import { importErrorText } from '@/services/importErrorMessages';
import { splitFrontmatter } from '@/services/wiki/frontmatter';
import {
  normalizeLinkUrl,
  replaceLinkRuns,
  replaceLinksInJson,
  revertLinkRuns,
  revertLinksInJson,
  type ReplacedJsonLink,
  type ReplacedLink,
} from '@/services/wiki/linkImport';
import { docToMarkdown, markdownToDoc } from '@/services/wiki/markdownRoundtrip';
import { markUserEdit } from '@/services/wiki/pageAttribution';
import { isTopicRel } from '@/services/wiki/wikiLayout';
import { isWikiLayoutV2 } from '@/services/wiki/wikiLayoutFlag';
import { readFile, writeFile } from '@/services/wiki/wikiService';
import { useLinkImportStore } from '@/stores/linkImportStore';
import { useWikiIndexStore } from '@/stores/wikiIndexStore';
import { useWikiStore } from '@/stores/wikiStore';
import { openEditorsFor } from './citeSource';

/** 换掉的链接闪一下淡链接蓝（App.css 的 .link-import-flash，1.4s 淡出） */
const FLASH_CLASS = 'link-import-flash';
const FLASH_MS = 1400;
/** toast 停留时长；撤销要追踪的位置也只追这么久（外加一点余量） */
const TOAST_MS = 6000;

type LinkedBook = { id: string; title: string };

function dirOf(rel: string): string {
  const at = rel.lastIndexOf('/');
  return at === -1 ? '' : rel.slice(0, at);
}

function flash(editor: Editor, items: readonly ReplacedLink[]): void {
  for (const item of items) {
    const dom = editor.view.nodeDOM(item.pos);
    if (!(dom instanceof HTMLElement)) continue;
    dom.classList.remove(FLASH_CLASS);
    void dom.offsetWidth;
    dom.classList.add(FLASH_CLASS);
    window.setTimeout(() => dom.classList.remove(FLASH_CLASS), FLASH_MS);
  }
}

/** 一只编辑器里换链接；返回换了几处与撤销动作（换不了的返回 null） */
function replaceInEditor(editor: Editor, key: string, book: LinkedBook): { count: number; undo: () => boolean } | null {
  const result = replaceLinkRuns(editor.state, key, book);
  if (!result) return null;
  editor.view.dispatch(result.tr);
  let items = result.replaced;
  flash(editor, items);
  // 之后用户接着写会挪动位置：跟着每个事务把位置映射过去，撤销时才找得到那几处
  const follow = ({ transaction }: { transaction: { mapping: { mapResult: (pos: number, assoc?: number) => { pos: number; deleted: boolean } } } }) => {
    items = items.flatMap(item => {
      const mapped = transaction.mapping.mapResult(item.pos, 1);
      return mapped.deleted ? [] : [{ ...item, pos: mapped.pos }];
    });
  };
  editor.on('transaction', follow);
  const stop = () => { editor.off('transaction', follow); };
  window.setTimeout(stop, TOAST_MS * 2);
  return {
    count: result.replaced.length,
    undo: () => {
      stop();
      if (editor.isDestroyed) return false;
      const tr = revertLinkRuns(editor.state, items, book.id);
      if (tr) editor.view.dispatch(tr);
      return true;
    },
  };
}

/** 页面正文（不含页头与文末空白）进出 JSON 改一遍，写回并记成用户自己的改动；没变化不写 */
async function rewritePageBody<T>(
  root: string,
  rel: string,
  edit: (doc: ReturnType<typeof markdownToDoc>) => { doc: ReturnType<typeof markdownToDoc>; result: T; changed: boolean },
): Promise<T | null> {
  // 主题文件（TipTap 原生文档）现在没有正文，外部链接只会出现在 markdown 页面里
  if (isTopicRel(rel)) return null;
  const text = await readFile(root, rel);
  const { body: rest } = splitFrontmatter(text);
  // 页头、正文前后的空白都原样拼回：只有正文本身进出 JSON
  const lead = /^\s*/.exec(rest)?.[0] ?? '';
  const head = text.slice(0, text.length - rest.length) + lead;
  const full = rest.slice(lead.length);
  const tail = /\s*$/.exec(full)?.[0] ?? '';
  const body = full.slice(0, full.length - tail.length);
  const out = edit(markdownToDoc(body));
  if (!out.changed) return out.result;
  const next = head + docToMarkdown(out.doc) + tail;
  await writeFile(root, rel, next);
  await markUserEdit(root, rel, next).catch(() => {});
  useWikiStore.getState().noteExternalWrite(rel);
  void useWikiIndexStore.getState().syncPages([rel]);
  return out.result;
}

/** 没开着的页面里换链接 */
async function replaceInFile(root: string, rel: string, key: string, book: LinkedBook): Promise<{ count: number; undo: () => void } | null> {
  const replaced = await rewritePageBody<ReplacedJsonLink[]>(root, rel, doc => {
    const out = replaceLinksInJson(doc, key, book);
    return { doc: out.doc, result: out.replaced, changed: out.replaced.length > 0 };
  });
  if (!replaced || replaced.length === 0) return null;
  return {
    count: replaced.length,
    undo: () => {
      void rewritePageBody(root, rel, doc => {
        const out = revertLinksInJson(doc, replaced);
        return { doc: out.doc, result: out.count, changed: out.count > 0 };
      }).catch(err => console.warn('[linkImport] revert failed:', err));
    },
  };
}

/**
 * 这一页里同一网址的链接全部换成指向 book，toast 报几处、带撤销。
 * imported = 刚导入的（toast 写标题）；否则是链接到已收录的那篇。
 */
export async function relinkPage({ rel, url, book, imported }: {
  rel: string;
  url: string;
  book: LinkedBook;
  imported: boolean;
}): Promise<number> {
  const key = normalizeLinkUrl(url);
  const editors = openEditorsFor(rel).filter(editor => !editor.isDestroyed && editor.isEditable);
  let count = 0;
  const undos: Array<() => void> = [];
  if (editors.length > 0) {
    // 同一页开了好几栏就每一栏都换：只换一栏的话，别栏的自动保存会把旧链接写回去
    for (const editor of editors) {
      const done = replaceInEditor(editor, key, book);
      if (!done) continue;
      count = Math.max(count, done.count);
      undos.push(done.undo);
    }
  } else {
    const root = useWikiStore.getState().root;
    const done = root ? await replaceInFile(root, rel, key, book) : null;
    if (done) {
      count = done.count;
      undos.push(done.undo);
    }
  }

  if (count === 0) {
    // 导入期间用户把链接都删了：资料照样收下，只是没有链接可改
    if (imported) toast(i18n.t('editor:linkImport.importedNoLinks', { title: book.title }));
    return 0;
  }
  const message = imported
    ? i18n.t('editor:linkImport.imported', { title: book.title, count })
    : i18n.t('editor:linkImport.linked', { count });
  toast(message, {
    duration: TOAST_MS,
    action: {
      label: i18n.t('editor:linkImport.undo'),
      onClick: () => { for (const undo of undos) undo(); },
    },
  });
  return count;
}

/** 失败原因：认得出的导入错误用现成文案，认不出的说「网页打不开」；去掉句尾标点，好嵌进整句里 */
function failureReason(message: string | undefined): string {
  return importErrorText(message, i18n.t('editor:linkImport.reasonFallback')).replace(/[。.！!]+$/, '');
}

/**
 * 「导入到本主题」：同一网址已经在导入就什么都不做。
 * 落点 = 这一页所在的文件夹（新布局）；老布局不落盘，导入后把资料放进当前主题的 book_ids。
 */
export async function importLinkIntoPage({ url, rel, topicRel }: {
  url: string;
  rel: string;
  topicRel?: string;
}): Promise<void> {
  const key = normalizeLinkUrl(url);
  const store = useLinkImportStore.getState();
  if (store.jobs[key]?.status === 'busy') return;
  const root = useWikiStore.getState().root;
  if (!root) return;
  store.setJob(key, { status: 'busy' });
  try {
    // 书库 store 连着解析器与 pdfjs，静态引进来会让每个挂编辑器的地方都背上它（同 WikiEditor 的 preloadBookStore）
    const { useBookStore } = await import('@/stores/bookStore');
    const folderLayout = isWikiLayoutV2(root);
    const destDir = folderLayout ? dirOf(rel) || undefined : undefined;
    const [result] = await useBookStore.getState().importBooks(
      [{ type: 'path', path: url.trim() }],
      undefined,
      undefined,
      { destDir },
    );
    let book = result?.book;
    const imported = !!book;
    // 库里其实已经有了（网址写法不同没认出来）：不再导，也不挪，只改链接
    if (!book && result?.error === 'DUPLICATE' && result.existingBookId) {
      book = useBookStore.getState().books.find(item => item.id === result.existingBookId);
    }
    if (!book) {
      useLinkImportStore.getState().setJob(key, { status: 'failed', reason: failureReason(result?.errorMessage) });
      return;
    }
    if (imported && !folderLayout && topicRel) {
      const { moveBooksToTopic } = await import('@/services/topics/setBooksTopics');
      await moveBooksToTopic(root, [book.id], topicRel).catch(err => console.warn('[linkImport] put into topic failed:', err));
    }
    useLinkImportStore.getState().clearJob(key);
    // 资料已经收下了；改链接失败不能反过来报「没导入成功」
    await relinkPage({ rel, url, book, imported }).catch(err => console.warn('[linkImport] relink failed:', err));
  } catch (err) {
    console.warn('[linkImport] import failed:', err);
    useLinkImportStore.getState().setJob(key, { status: 'failed', reason: failureReason(String(err)) });
  }
}
