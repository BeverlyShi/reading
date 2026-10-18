/**
 * agentAttachments.ts — 助手输入框的附件：存盘、图片缩小、PDF/EPUB 转好的文字落盘、移除、用系统程序打开。
 *
 * 一个附件一个目录 <数据目录>/agent/attachments/<uuid>/，不进资料库也不进 wiki；发出去以后会话里只记路径，
 * 删对话时由助手进程按路径一起删（packages/agent/src/sessions.ts）。
 * 加了没发的（点了 ×、退出 app、页面刷新）会留下没人用的目录：app 启动后过一会儿清一遍（cleanOrphanAttachments）。
 * 哪个模型能读什么由界面按 @reading/core/agent 的规则先拦；这里再兜一道：两个模型都读不了的格式、超大的文件一律不收。
 * 图片在这里缩小（最长边 2048），模型看图用不到原图分辨率，相机原图十几 MB 也能加。
 */

import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { nativeImage, shell } from 'electron';
import {
  AGENT_ATTACHMENTS_SUBDIR,
  AGENT_FILE_MAX_BYTES,
  AGENT_IMAGE_MAX_BYTES,
  AGENT_MODEL_READS,
  attachmentIdsIn,
  attachmentKind,
  type AgentAttachment,
} from '@reading/core/agent';
import { getAppDataDir } from '@reading/core/paths';
import { tr } from '@reading/core/uiLang';
import { registerCommand } from './commands';

const IMAGE_MAX_SIDE = 2048;
/** 缩小后的 PNG 超过这个就改存 JPEG（截图留 PNG 保字迹清楚，照片转 JPEG） */
const PNG_KEEP_BYTES = 3 * 1024 * 1024;
const ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const readable = new Set(Object.values(AGENT_MODEL_READS).flat());

export function attachmentsRoot(): string {
  return path.join(getAppDataDir(), ...AGENT_ATTACHMENTS_SUBDIR);
}

function inside(p: string, root: string): boolean {
  const rel = path.relative(root, path.resolve(p));
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

/** 只留文件名本身，去掉路径分隔和控制字符 */
function safeName(raw: string): string {
  const base = path.basename(raw).replace(/[\u0000-\u001f/\\:]/g, '_').trim();
  return base && base !== '.' && base !== '..' ? base : 'file';
}

function megabytes(bytes: number): string {
  return `${Math.round(bytes / 1024 / 1024)}MB`;
}

async function storeImage(dir: string, name: string, input: { path?: string; bytes?: Uint8Array }): Promise<{ file: string; mime: string }> {
  let img = input.path ? nativeImage.createFromPath(input.path) : nativeImage.createFromBuffer(Buffer.from(input.bytes!));
  if (img.isEmpty()) throw new Error(tr('这张图片打不开', 'This image could not be opened'));
  const { width, height } = img.getSize();
  const longest = Math.max(width, height);
  if (longest > IMAGE_MAX_SIDE) {
    const scale = IMAGE_MAX_SIDE / longest;
    img = img.resize({ width: Math.round(width * scale), height: Math.round(height * scale), quality: 'best' });
  }
  const stem = name.replace(/\.[^.]+$/, '') || 'image';
  const isJpeg = /\.(jpe?g)$/i.test(name);
  const png = isJpeg ? null : img.toPNG();
  if (png && png.length <= PNG_KEEP_BYTES) {
    const file = path.join(dir, `${stem}.png`);
    await fs.writeFile(file, png);
    return { file, mime: 'image/png' };
  }
  const file = path.join(dir, `${stem}.jpg`);
  await fs.writeFile(file, img.toJPEG(85));
  return { file, mime: 'image/jpeg' };
}

/** 收一个附件：path（选的、拖进来的）或 bytes（粘贴的） */
async function addAttachment(a: { path?: string; bytes?: Uint8Array; name?: string; mime?: string }): Promise<AgentAttachment> {
  if (!a.path && !a.bytes) throw new Error('missing path or bytes');
  const name = safeName(a.name || (a.path ? path.basename(a.path) : 'image.png'));
  const kind = attachmentKind(name, a.mime);
  if (!readable.has(kind)) throw new Error(tr('助手读不了这种格式', 'The assistant cannot read this file type'));
  const size = a.path ? (await fs.stat(a.path)).size : a.bytes!.byteLength;
  const limit = kind === 'image' ? AGENT_IMAGE_MAX_BYTES : AGENT_FILE_MAX_BYTES;
  if (size > limit) throw new Error(tr(`超过 ${megabytes(limit)}`, `Larger than ${megabytes(limit)}`));

  const id = randomUUID();
  const dir = path.join(attachmentsRoot(), id);
  await fs.mkdir(dir, { recursive: true });
  try {
    if (kind === 'image') {
      const { file, mime } = await storeImage(dir, name, a);
      return { id, kind, name, size, path: file, mime };
    }
    const file = path.join(dir, name);
    if (a.path) await fs.copyFile(a.path, file);
    else await fs.writeFile(file, a.bytes!);
    return { id, kind, name, size, path: file };
  } catch (e) {
    await fs.rm(dir, { recursive: true, force: true });
    throw e;
  }
}

function dirOf(id: unknown): string {
  if (typeof id !== 'string' || !ID_RE.test(id)) throw new Error(`bad attachment id: ${String(id)}`);
  return path.join(attachmentsRoot(), id);
}

/** 刚建的先不动：万一启动时正赶上有人在加附件 */
const ORPHAN_GRACE_MS = 60 * 60 * 1000;

/**
 * 清掉没有任何会话用到的附件目录。界面里没发的附件不落盘到任何地方，app 一重启就没了，
 * 所以启动时会话里没提到的目录都是残留。
 */
export async function cleanOrphanAttachments(): Promise<number> {
  const root = attachmentsRoot();
  const dirs = (await fs.readdir(root).catch(() => [] as string[])).filter(d => ID_RE.test(d));
  if (dirs.length === 0) return 0;
  const sessionsDir = path.join(getAppDataDir(), 'agent', 'sessions');
  const files = (await fs.readdir(sessionsDir).catch(() => [] as string[])).filter(f => f.endsWith('.jsonl'));
  const used = new Set<string>();
  for (const f of files) {
    const raw = await fs.readFile(path.join(sessionsDir, f), 'utf8').catch(() => '');
    for (const id of attachmentIdsIn(raw)) used.add(id);
  }
  const now = Date.now();
  let removed = 0;
  for (const d of dirs) {
    if (used.has(d)) continue;
    const stat = await fs.stat(path.join(root, d)).catch(() => null);
    if (!stat || now - stat.mtimeMs < ORPHAN_GRACE_MS) continue;
    await fs.rm(path.join(root, d), { recursive: true, force: true });
    removed++;
  }
  return removed;
}

registerCommand('agent_attach_add', a => addAttachment({
  path: typeof a.path === 'string' ? a.path : undefined,
  bytes: a.bytes instanceof Uint8Array ? a.bytes : undefined,
  name: typeof a.name === 'string' ? a.name : undefined,
  mime: typeof a.mime === 'string' ? a.mime : undefined,
}));

/** PDF / EPUB 转好的文字（界面用阅读器那套解析转的） */
registerCommand('agent_attach_text', async a => {
  const dir = dirOf(a.id);
  const file = path.join(dir, `${safeName(String(a.name ?? 'text'))}.txt`);
  await fs.writeFile(file, String(a.text ?? ''), 'utf8');
  return file;
});

registerCommand('agent_attach_remove', async a => {
  await fs.rm(dirOf(a.id), { recursive: true, force: true });
  return null;
});

registerCommand('agent_attach_open', async a => {
  const p = String(a.path ?? '');
  if (!inside(p, attachmentsRoot())) throw new Error('not an attachment');
  const err = await shell.openPath(p);
  if (err) throw new Error(err);
  return null;
});
