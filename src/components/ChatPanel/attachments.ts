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
 * 两道闸必须在这里把住，因为原生拖放是**整个 webview 级**的，不像 DOM 事件那样自带命中范围：
 *  1. 空 paths 一律忽略——应用内的元素拖拽（书卡拖进主题分组）同样会触发这些事件，
 *     只是 paths 为空；不挡住的话拖一张书卡就会点亮对话面板的投放遮罩；
 *  2. 落点必须经 hitTest 判在面板里——否则拖文件到书架上也会往（可能还关着的）
 *     对话框里塞附件。事件给的是**物理像素**坐标，换算成 CSS 像素再比。
 */
export function subscribeFileDrop(handlers: {
  /** 落点是否归本面板管（面板开着 + 指针在面板内）；坐标已换算成 CSS 像素 */
  hitTest: (point: { x: number; y: number }) => boolean;
  onOver: () => void;
  onLeave: () => void;
  onDrop: (paths: string[]) => void;
}): () => void {
  if (!isTauri()) return () => {};
  let unlisten: (() => void) | null = null;
  let disposed = false;

  const toCssPoint = (position: { x: number; y: number }) => {
    const ratio = window.devicePixelRatio || 1;
    return { x: position.x / ratio, y: position.y / ratio };
  };

  void (async () => {
    try {
      const { getCurrentWebview } = await import('@tauri-apps/api/webview');
      const stop = await getCurrentWebview().onDragDropEvent(event => {
        const payload = event.payload;
        if (payload.type === 'leave') {
          handlers.onLeave();
          return;
        }
        // enter 与 over 同处理：enter 带 paths，over 只有坐标，都只用来点亮遮罩
        if (payload.type === 'enter' || payload.type === 'over') {
          const inside = handlers.hitTest(toCssPoint(payload.position));
          // 应用内元素拖拽（paths 为空）不该点亮投放遮罩
          const isFileDrag = payload.type === 'over' || payload.paths.length > 0;
          if (inside && isFileDrag) handlers.onOver();
          else handlers.onLeave();
          return;
        }
        // drop
        handlers.onLeave();
        if (payload.paths.length === 0) return;
        if (!handlers.hitTest(toCssPoint(payload.position))) return;
        handlers.onDrop(payload.paths);
      });
      if (disposed) stop();
      else unlisten = stop;
    } catch {
      // 拖放不可用（开关关着 / 旧版本）不该拖累输入框，静默降级到「只能点回形针」
    }
  })();

  return () => {
    disposed = true;
    unlisten?.();
    unlisten = null;
  };
}
