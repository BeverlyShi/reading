/**
 * canvas/cardMedia.ts — 写作卡片内嵌媒体块（canvas_card_media / v88）的登记与回收。
 *
 * 卡片正文里的 mediaBlock 方块只存 mediaId + kind + ext，**不存路径、不存 asset URL**：
 * 路径是运行时算出来的（`$APPDATA/canvas_media/blocks/<id>.<ext>` → convertFileSrc），
 * 把它写进 doc_json，换台机器或换个 app 目录就全断了。
 *
 * 文件的拷贝与哈希在 Rust（src-tauri/src/canvas_media.rs）：500MB 的视频不该整个读进 JS。
 * 这一层只管三件事：去重决策（把该卡已有的 hash 交给 Rust 判）、登记表读写、回收。
 *
 * 回收有两条线，都是「先删行、再删文件」——文件删失败只留个孤儿文件，登记行删失败会让
 * 已经不在正文里的块永远回不来：
 *   - gcCardMedia：正文里已经删掉的块，超过宽限期才动手（TipTap 撤销会把块还回来）。
 *   - gcOrphanCardMedia：卡整张删了留下的孤儿行，画布挂载时扫一次。
 */
import { getDb } from '../db';
import { isTauri } from '../env';
import { execWithRetry } from './dbUtil';

export type CardMediaKind = 'image' | 'audio' | 'video';

/** 一条登记 = 一个落在 `canvas_media/blocks/` 里的文件。 */
export interface CardMediaRow {
  id: string;
  cardId: string;
  /** 文件内容 sha1（hex），单卡内的去重判据 */
  hash: string;
  kind: CardMediaKind;
  /** 小写扩展名，不带点 */
  ext: string;
  mime: string;
  /** 原文件名，只用于展示（音频块下面那行小字） */
  fileName: string;
  size: number;
  createdAt: number;
}

/** 单文件上限 500MB，与 Rust 侧 MAX_MEDIA_BYTES 同一口径。 */
export const CARD_MEDIA_MAX_BYTES = 500 * 1024 * 1024;

/** 正文里的块删掉后，登记行的宽限期：10 分钟。TipTap 一次撤销就能把块还回来，不能立删。 */
const GC_GRACE_MS = 10 * 60 * 1000;

/** 扩展名 → 媒体类型。白名单与 Rust 侧 normalize_ext 必须保持同一份内容。 */
const EXT_KIND: Record<string, CardMediaKind> = {
  jpg: 'image', jpeg: 'image', png: 'image', gif: 'image',
  webp: 'image', avif: 'image', bmp: 'image', svg: 'image',
  mp3: 'audio', m4a: 'audio', wav: 'audio', ogg: 'audio', flac: 'audio', aac: 'audio',
  mp4: 'video', mov: 'video', webm: 'video', m4v: 'video',
};

/** 扩展名 → MIME。`<video>` / `<audio>` 靠它挑解码器；认不出的交给浏览器嗅探（空串）。 */
const EXT_MIME: Record<string, string> = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif',
  webp: 'image/webp', avif: 'image/avif', bmp: 'image/bmp', svg: 'image/svg+xml',
  mp3: 'audio/mpeg', m4a: 'audio/mp4', wav: 'audio/wav', ogg: 'audio/ogg',
  flac: 'audio/flac', aac: 'audio/aac',
  mp4: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', m4v: 'video/x-m4v',
};

const normalizeExt = (ext: string): string => ext.trim().replace(/^\./, '').toLowerCase();

/** 白名单外一律 null（调用方据此拒绝，不猜）。 */
export function kindOfExt(ext: string): CardMediaKind | null {
  return EXT_KIND[normalizeExt(ext)] ?? null;
}

export function mimeOfExt(ext: string): string {
  return EXT_MIME[normalizeExt(ext)] ?? '';
}

/** 系统文件选择器的过滤器：一类一项，选图片时不该看见一屏 mp4。 */
export const DIALOG_FILTERS: Record<CardMediaKind, { name: string; extensions: string[] }> = {
  image: { name: '图片', extensions: ['jpg', 'jpeg', 'png', 'gif', 'webp', 'avif', 'bmp', 'svg'] },
  audio: { name: '音频', extensions: ['mp3', 'm4a', 'wav', 'ogg', 'flac', 'aac'] },
  video: { name: '视频', extensions: ['mp4', 'mov', 'webm', 'm4v'] },
};

interface CardMediaDbRow {
  id: string; card_id: string; hash: string; kind: string; ext: string;
  mime: string; file_name: string; size: number; created_at: number;
}

const toRow = (r: CardMediaDbRow): CardMediaRow => ({
  id: r.id,
  cardId: r.card_id,
  hash: r.hash,
  // 脏值回落 image（同 mappers 的容错纪律）：类型读不出来不该把整张卡带崩
  kind: r.kind === 'audio' || r.kind === 'video' ? r.kind : 'image',
  ext: r.ext,
  mime: r.mime,
  fileName: r.file_name,
  size: r.size,
  createdAt: r.created_at,
});

interface ImportOutput {
  hash: string;
  size: number;
  ext: string;
  duplicate: boolean;
}

/** `/a/b/c.png` → `c.png`（Windows 反斜杠一并处理） */
const baseName = (path: string): string => path.split(/[\\/]/).pop() ?? path;

/** 取某张卡的全部媒体登记（created_at 升序）。非 Tauri → 空。 */
export async function listCardMedia(cardId: string): Promise<CardMediaRow[]> {
  if (!isTauri()) return [];
  const db = await getDb();
  const rows = await db.select<CardMediaDbRow[]>(
    'SELECT * FROM canvas_card_media WHERE card_id = ? ORDER BY created_at',
    [cardId],
  );
  return rows.map(toRow);
}

/**
 * 弹系统文件选择器 → 拷进媒体目录 → 落登记行。取消返回 null。
 * 同一张卡里选中同一个文件（内容相同即可，文件名无所谓）不会拷第二份，直接复用旧登记行。
 */
export async function pickAndImportCardMedia(
  cardId: string,
  kind: CardMediaKind,
): Promise<CardMediaRow | null> {
  if (!isTauri()) throw new Error('媒体导入仅桌面版支持');

  const { open } = await import('@tauri-apps/plugin-dialog');
  const picked = await open({ multiple: false, filters: [DIALOG_FILTERS[kind]] });
  if (!picked) return null;
  const srcPath = Array.isArray(picked) ? picked[0] : picked;
  if (!srcPath) return null;

  const existing = await listCardMedia(cardId);
  const { invoke } = await import('@tauri-apps/api/core');
  const mediaId = crypto.randomUUID();
  const out = await invoke<ImportOutput>('import_card_media', {
    input: { srcPath, mediaId, knownHashes: existing.map(r => r.hash) },
  });

  if (out.duplicate) {
    const dup = existing.find(r => r.hash === out.hash);
    // knownHashes 就是从 existing 里取的，命中却找不回行只可能是并发改表；文件没拷，只能报错
    if (!dup) throw new Error('媒体导入失败：重复文件的登记行已丢失');
    return dup;
  }

  const row: CardMediaRow = {
    id: mediaId,
    cardId,
    hash: out.hash,
    kind: kindOfExt(out.ext) ?? kind,
    ext: out.ext,
    mime: mimeOfExt(out.ext),
    fileName: baseName(srcPath),
    size: out.size,
    createdAt: Date.now(),
  };
  try {
    const db = await getDb();
    await execWithRetry(
      db,
      `INSERT INTO canvas_card_media (id, card_id, hash, kind, ext, mime, file_name, size, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [row.id, row.cardId, row.hash, row.kind, row.ext, row.mime, row.fileName, row.size, row.createdAt],
    );
  } catch (e) {
    // 登记失败就没人认得这个文件了 → 当场删掉，别在数据目录里留垃圾
    await invoke('remove_card_media_file', { mediaId: row.id, ext: row.ext }).catch(() => {});
    throw e;
  }
  return row;
}

/** mediaId+ext → asset URL 的缓存。路径是纯函数算出来的，同一个块每次渲染没必要再问一遍系统。 */
const srcCache = new Map<string, string>();

/** 媒体文件的可渲染地址（asset 协议）。非 Tauri 返回空串，调用方据此渲占位。 */
export async function cardMediaSrc(mediaId: string, ext: string): Promise<string> {
  if (!isTauri()) return '';
  const key = `${mediaId}.${ext}`;
  const hit = srcCache.get(key);
  if (hit) return hit;
  const { convertFileSrc } = await import('@tauri-apps/api/core');
  const { appDataDir, join } = await import('@tauri-apps/api/path');
  const path = await join(await appDataDir(), 'canvas_media', 'blocks', key);
  const url = convertFileSrc(path);
  srcCache.set(key, url);
  return url;
}

/** 删一条登记 + 它的文件。文件删失败不影响行删掉（孤儿文件是可接受的损耗）。 */
async function dropMedia(row: Pick<CardMediaRow, 'id' | 'ext'>): Promise<void> {
  const db = await getDb();
  await execWithRetry(db, 'DELETE FROM canvas_card_media WHERE id = ?', [row.id]);
  const { invoke } = await import('@tauri-apps/api/core');
  await invoke('remove_card_media_file', { mediaId: row.id, ext: row.ext }).catch(() => {});
  srcCache.delete(`${row.id}.${row.ext}`);
}

/**
 * 落库后的顺手回收：该卡登记表里已经不在正文中、且建立超过宽限期的行。返回删了几条。
 * 宽限期是刚性的——刚插进来又被撤销掉的块必须还能回来。
 */
export async function gcCardMedia(cardId: string, liveMediaIds: Set<string>): Promise<number> {
  if (!isTauri()) return 0;
  const rows = await listCardMedia(cardId);
  const cutoff = Date.now() - GC_GRACE_MS;
  const doomed = rows.filter(r => !liveMediaIds.has(r.id) && r.createdAt < cutoff);
  for (const row of doomed) await dropMedia(row);
  return doomed.length;
}

/** 卡整张删掉后留下的孤儿登记行。画布挂载时跑一次，吞错。返回删了几条。 */
export async function gcOrphanCardMedia(): Promise<number> {
  if (!isTauri()) return 0;
  const db = await getDb();
  const rows = await db.select<CardMediaDbRow[]>(
    'SELECT * FROM canvas_card_media WHERE card_id NOT IN (SELECT id FROM canvas_cards)',
  );
  for (const row of rows) await dropMedia({ id: row.id, ext: row.ext });
  return rows.length;
}

/**
 * 递归扫 TipTap 文档 JSON，收出所有 mediaBlock 的 mediaId（GC 的「还活着」名单）。
 * 传字符串（doc_json 原文）或已解析的对象都行；解析不了 / 结构不认识一律回空集——
 * 宁可少删（留个孤儿文件），也不能因为读不懂文档就把正文里还在用的文件删掉。
 */
export function collectMediaIds(docJson: unknown): Set<string> {
  const ids = new Set<string>();
  let root: unknown = docJson;
  if (typeof root === 'string') {
    if (!root.trim()) return ids;
    try {
      root = JSON.parse(root);
    } catch {
      return ids;
    }
  }
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) {
      node.forEach(walk);
      return;
    }
    if (!node || typeof node !== 'object') return;
    const n = node as { type?: unknown; attrs?: unknown; content?: unknown };
    if (n.type === 'mediaBlock' && n.attrs && typeof n.attrs === 'object') {
      const mediaId = (n.attrs as { mediaId?: unknown }).mediaId;
      if (typeof mediaId === 'string' && mediaId) ids.add(mediaId);
    }
    if (n.content) walk(n.content);
  };
  walk(root);
  return ids;
}
