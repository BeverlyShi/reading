/**
 * attachments.ts — 对话输入框的附件模型（对话内导入 · 决策 3/17）
 *
 * 只做三件事：把「用户选中/拖进来的文件」归一成 chip 能渲的形状、按扩展名过滤、给出体积文案。
 * 不含 React，纯函数 + 两个薄薄的 Tauri 适配（取文件大小 / 订阅拖放事件），便于单测。
 *
 * 平台边界（决策 10）：附件一律走真实磁盘路径（Tauri 文件对话框与原生拖放给的都是绝对路径），
 * 浏览器预览模式下拿不到路径，所以那边不启用——但代码不能报错，一律安静降级。
 */

import { isTauri } from '@/services/env';
import { getExtension, getFileName, BOOK_EXTENSIONS, MEDIA_EXTENSIONS } from '@/services/fileService';

/** 输入框上方一枚 chip = 一个待发送的附件 */
export interface ChatAttachment {
  /** 前端本地 id（删除/去重用），不进任何持久化 */
  id: string;
  name: string;
  /** 磁盘绝对路径——模型据此调 import_to_bookshelf */
  path: string;
  /** 字节数；取不到就不显示体积 */
  size?: number;
}

/** chip 的类型着色分档（与原型 --type-* 一一对应） */
export type AttachmentKind = 'pdf' | 'epub' | 'txt' | 'media';

export function attachmentKind(name: string): AttachmentKind {
  const ext = getExtension(name);
  if (ext === 'pdf') return 'pdf';
  if (ext === 'epub') return 'epub';
  if ((MEDIA_EXTENSIONS as readonly string[]).includes(ext)) return 'media';
  return 'txt';
}

export function isAcceptedAttachment(path: string): boolean {
  const ext = getExtension(path);
  return (BOOK_EXTENSIONS as readonly string[]).includes(ext)
    || (MEDIA_EXTENSIONS as readonly string[]).includes(ext);
}

/** 人话体积：1MB 以上给一位小数，以下按 KB 取整（至少 1 KB，别显示 0 KB） */
export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '';
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/** 一条路径 → 一枚 chip（体积由调用方补，取不到就空着） */
export function attachmentOf(path: string, size?: number): ChatAttachment {
  return {
    id: `${path}#${crypto.randomUUID()}`,
    name: getFileName(path),
    path,
    ...(size !== undefined ? { size } : {}),
  };
}

/**
 * 批量收下路径：过滤不支持的扩展名、去掉已在列表里的同一路径，返回「收下的」与「拒掉的」。
 * 拒掉的交给调用方弹一句提示（措辞与书架导入同源，见 ImportModal）。
 */
export function acceptAttachments(
  existing: ChatAttachment[],
  paths: string[],
): { accepted: string[]; rejected: string[] } {
  const known = new Set(existing.map(a => a.path));
  const accepted: string[] = [];
  const rejected: string[] = [];
  for (const path of paths) {
    if (!isAcceptedAttachment(path)) { rejected.push(path); continue; }
    if (known.has(path) || accepted.includes(path)) continue;
    accepted.push(path);
  }
  return { accepted, rejected };
}

/**
 * 附件说明块：追加进用户消息正文，模型据此知道有哪些文件、路径是什么（可以直接喂给
 * import_to_bookshelf）。沿用划词引用 `[引用] …` 的先例——「文本之外的东西」一律写进消息正文，
 * 从而白拿持久化与历史回放，不必为它另开一张表。
 *
 * 形如：
 *   [附件] 深度工作.pdf (/Users/x/books/深度工作.pdf)
 *   [附件] 心流.epub (/Users/x/books/心流.epub)
 *   <空行>
 *   帮我导入这两本
 */
export function attachmentBlock(attachments: Pick<ChatAttachment, 'name' | 'path'>[]): string {
  return attachments.map(a => `[附件] ${a.name} (${a.path})`).join('\n');
}

const ATTACHMENT_LINE = /^\[附件\] (.+) \((.+)\)$/;

/**
 * 把说明块从正文里拆回来（历史回放时消息只剩字符串，chip 得从这里长出来）。
 * 当轮消息优先用内存里的结构化 attachments，这条路只兜刷新/翻历史。
 */
export function splitAttachmentBlock(content: string): {
  body: string;
  attachments: Pick<ChatAttachment, 'name' | 'path'>[];
} {
  const lines = content.split('\n');
  const attachments: Pick<ChatAttachment, 'name' | 'path'>[] = [];
  let i = 0;
  for (; i < lines.length; i += 1) {
    const match = ATTACHMENT_LINE.exec(lines[i]);
    if (!match) break;
    attachments.push({ name: match[1], path: match[2] });
  }
  if (attachments.length === 0) return { body: content, attachments: [] };
  // 说明块与正文之间约定隔一个空行；没有正文时（只发附件）body 为空
  if (lines[i] === '') i += 1;
  return { body: lines.slice(i).join('\n'), attachments };
}

/** 取文件体积；非桌面端或读不到（权限/文件已移走）一律返回 undefined，不打断加 chip */
export async function readFileSize(path: string): Promise<number | undefined> {
  if (!isTauri()) return undefined;
  try {
    const { stat } = await import('@tauri-apps/plugin-fs');
    const info = await stat(path);
    return typeof info.size === 'number' ? info.size : undefined;
  } catch {
    return undefined;
  }
}

/**
 * 订阅 webview 的原生拖放事件，回调拿到的是**真实绝对路径**（要求
 * `tauri.conf.json` 的 `app.windows[].dragDropEnabled = true`）。返回注销函数。
 *
 * 刻意**不用事件里的坐标做命中判断**（第一版这么写，结果拖进来毫无反应）：
 * macOS 上 wry 把 AppKit 的 draggingLocation 原样传出来，那是**逻辑点**，而 Tauri 把它
 * 类型标成 PhysicalPosition；Retina 上按物理像素除以 devicePixelRatio 会把落点整体缩到
 * 左上角，永远落不进面板矩形。加上官方文档明说「devtools 打开时该坐标不准」，这个量
 * 根本不适合当开关。改为只认两件与坐标无关的事实：
 *  1. 这一次拖的是不是文件——应用内元素拖拽（书卡拖进主题分组）也会触发同一组事件，
 *     只是 paths 为空。以 enter 那一下的 paths 记住整段拖拽的性质，后续 over 沿用它；
 *  2. 收口的面板此刻是不是可见（isDroppable，由调用方判断）。
 * 全应用只有这一个文件投放消费者，所以「窗口内任意位置松手 = 交给助手」不会产生歧义。
 */
export function subscribeFileDrop(handlers: {
  /** 此刻能不能收（面板可见）；与指针位置无关 */
  isDroppable: () => boolean;
  onOver: () => void;
  onLeave: () => void;
  onDrop: (paths: string[]) => void;
}): () => void {
  if (!isTauri()) return () => {};
  let unlisten: (() => void) | null = null;
  let disposed = false;
  // 本次拖拽是不是带文件的：enter 那一下定性，over 没有 paths 只能沿用
  let fileDrag = false;

  void (async () => {
    try {
      const { getCurrentWebview } = await import('@tauri-apps/api/webview');
      const stop = await getCurrentWebview().onDragDropEvent(event => {
        const payload = event.payload;
        if (import.meta.env.DEV) {
          console.debug('[attachments] drag event', payload.type,
            'paths' in payload ? payload.paths : undefined);
        }
        switch (payload.type) {
          case 'enter':
            fileDrag = payload.paths.length > 0;
            if (fileDrag && handlers.isDroppable()) handlers.onOver();
            return;
          case 'over':
            if (fileDrag && handlers.isDroppable()) handlers.onOver();
            return;
          case 'drop':
            fileDrag = false;
            handlers.onLeave();
            if (payload.paths.length === 0 || !handlers.isDroppable()) return;
            handlers.onDrop(payload.paths);
            return;
          default:
            fileDrag = false;
            handlers.onLeave();
        }
      });
      if (disposed) stop();
      else unlisten = stop;
    } catch (err) {
      // 拖放不可用（开关关着 / 旧版本）不该拖累输入框，静默降级到「只能点回形针」
      if (import.meta.env.DEV) console.debug('[attachments] 原生拖放订阅失败', err);
    }
  })();

  return () => {
    disposed = true;
    unlisten?.();
    unlisten = null;
  };
}
