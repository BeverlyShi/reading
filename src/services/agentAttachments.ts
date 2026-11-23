/**
 * agentAttachments.ts — 助手输入框的附件：交给主进程存盘（图片在那边缩小），PDF / EPUB 在这里用阅读器那套解析转成文字。
 *
 * 规则（哪个模型能读什么、大小上限）在 @reading/core/agent；主进程那端见 packages/desktop/src/agentAttachments.ts。
 */

import {
  AGENT_MODEL_READS,
  attachmentExtensions,
  type AgentAttachment,
  type AgentModelId,
} from '@reading/core/agent';
import { attachmentEpubText, type AttachmentSection } from '@reading/core/tools/bookText';
import { currentUiLanguage } from '@/i18n';
import { invoke, openDialog, readFile } from '@/platform';

/** 选的、拖进来的给路径；粘贴的、从网页里拖来的只有内容 */
export type AttachmentSource = { name: string; path: string } | { name: string; bytes: Uint8Array; mime?: string };

export async function sourceFromFile(file: File): Promise<AttachmentSource> {
  const path = window.wenji?.pathForFile(file) ?? '';
  if (path) return { name: file.name, path };
  return { name: file.name || 'image.png', bytes: new Uint8Array(await file.arrayBuffer()), mime: file.type || undefined };
}

export function storeAttachment(src: AttachmentSource): Promise<AgentAttachment> {
  return invoke<AgentAttachment>('agent_attach_add', { ...src });
}

export const removeAttachment = (id: string) => invoke<void>('agent_attach_remove', { id });
export const openAttachment = (path: string) => invoke<void>('agent_attach_open', { path });

/** 「上传文件或照片」：系统选择框里只列当前模型能读的格式 */
export async function pickAttachmentPaths(model: AgentModelId, filterName: string): Promise<string[]> {
  const extensions = AGENT_MODEL_READS[model].flatMap(attachmentExtensions);
  const picked = await openDialog({ multiple: true, filters: [{ name: filterName, extensions }] });
  if (!picked) return [];
  return Array.isArray(picked) ? picked : [picked];
}

// pdfjs / epubjs 用到时才加载：模块顶层引入 pdfjs 会让没有 DOMMatrix 的环境（jsdom 测试）一 import 就报错
async function pdfText(bytes: Uint8Array): Promise<string> {
  const pdfjsLib = await import('pdfjs-dist');
  pdfjsLib.GlobalWorkerOptions.workerSrc = '/pdf.worker.min.mjs';
  const task = pdfjsLib.getDocument({ data: bytes.slice().buffer });
  const doc = await task.promise;
  const pages: string[] = [];
  try {
    for (let i = 1; i <= doc.numPages; i++) {
      try {
        const page = await doc.getPage(i);
        const content = await page.getTextContent();
        const text = content.items.map(item => ('str' in item ? item.str : '')).join(' ').replace(/\s+/g, ' ').trim();
        page.cleanup();
        if (text) pages.push(`--- ${i} ---\n${text}`);
      } catch {
        // 坏页跳过
      }
    }
  } finally {
    await task.destroy();
  }
  return pages.join('\n\n');
}

/** 目录里的章名，按文件（去掉 # 片段）对到每一节；读不到目录就是空表 */
async function tocLabels(book: unknown): Promise<Map<string, string>> {
  const labels = new Map<string, string>();
  try {
    const nav = await (book as { loaded: { navigation: Promise<{ toc: TocItem[] }> } }).loaded.navigation;
    const walk = (items: TocItem[]) => {
      for (const item of items) {
        const file = (item.href ?? '').split('#')[0].split('/').pop() ?? '';
        if (file && item.label?.trim() && !labels.has(file)) labels.set(file, item.label.trim());
        if (item.subitems?.length) walk(item.subitems);
      }
    };
    walk(nav?.toc ?? []);
  } catch {
    // 没有目录：章名退回取每节第一行
  }
  return labels;
}

interface TocItem { href?: string; label?: string; subitems?: TocItem[] }

/** EPUB 附件 → 文字版：开头带目录（每节第几行），读一次开头就能跳到章节（见 core 的 attachmentEpubText） */
async function epubText(bytes: Uint8Array, name: string): Promise<string> {
  const { default: ePub } = await import('epubjs');
  const book = ePub(bytes.slice().buffer);
  try {
    await book.ready;
    const spine = book.spine as unknown as { items: Array<{ href?: string; index?: number }>; get(target: string | number): { load(fn: unknown): Promise<unknown>; unload(): void; document?: Document } | null };
    const loader = (book as unknown as { load: (...args: unknown[]) => unknown }).load.bind(book);
    const labels = await tocLabels(book);
    const sections: AttachmentSection[] = [];
    for (const [i, raw] of spine.items.entries()) {
      const section = spine.get(raw.href ?? raw.index ?? i);
      if (!section) continue;
      try {
        await section.load(loader);
        const body = section.document?.body;
        // textContent 不分段：块级元素后面补个换行，标题和正文才不会粘在一起
        body?.querySelectorAll('p,h1,h2,h3,h4,h5,h6,li,blockquote,pre,tr,div,br').forEach(el => el.after('\n'));
        const text = (body?.textContent ?? '').replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n\n').trim();
        const file = (raw.href ?? '').split('#')[0].split('/').pop() ?? '';
        if (text) sections.push({ title: labels.get(file) ?? '', text });
      } catch {
        // 坏章节跳过
      } finally {
        section.unload();
      }
    }
    return sections.length > 0 ? attachmentEpubText(name, sections, currentUiLanguage() === 'en' ? 'en' : 'zh') : '';
  } finally {
    book.destroy();
  }
}

/** PDF / EPUB 转成文字存在附件旁边；转不出字（扫描版）返回 null */
export async function convertAttachmentText(att: AgentAttachment): Promise<string | null> {
  const bytes = await readFile(att.path);
  const text = att.kind === 'pdf' ? await pdfText(bytes) : await epubText(bytes, att.name);
  if (!text.trim()) return null;
  return invoke<string>('agent_attach_text', { id: att.id, name: att.name, text });
}
