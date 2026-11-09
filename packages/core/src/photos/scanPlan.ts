/**
 * scanPlan — 导入前的「清点」纯规则：把选中的文件 / 文件夹（已递归展开成条目）分成五类，
 * 并列出自动跳过的部分与原因。I/O（遍历目录、查库）在 packages/desktop/src/photos/scan.ts。
 *
 * 规则：
 * - 按扩展名分照片 / 视频 / 音频 / 文档 / 书籍，大小写不敏感；其余扩展名 → unsupported。
 * - 系统文件跳过：文件名以 `.` / `._` 开头、Thumbs.db、desktop.ini，或任一路径段以 `.` 开头（隐藏目录）。
 * - RAW 与同目录同名的 JPG / JPEG / HEIC 并存 → RAW 跳过（rawWithJpg）；落单的 RAW 只在 mac 上导
 *   （系统 sips 能转），其他平台与 HEIC / HEIF 一样跳过（unsupportedOnPlatform）。
 * - Live Photo：mov 与同目录同名的照片并存 → 不算视频，跟着照片走（livePairs）；照片被跳过时 mov 随之跳过。
 * - 已导入过：照片按原路径或「文件名 + 大小」查 photos，其余按绝对路径查 books.file_path（duplicate）。
 *
 * 路径只做字符串处理（不依赖 node:path），分隔符按 platform 取；relPath 里 `/` 与 `\` 都认。
 * rootAbs 为空串时 relPath 本身就是绝对路径（Windows 上跨盘选择，找不到公共上级目录）。
 */

export const PHOTO_EXTS = ['jpg', 'jpeg', 'png', 'heic', 'heif', 'webp', 'gif', 'tif', 'tiff'] as const;
export const RAW_EXTS = ['cr2', 'cr3', 'nef', 'arw', 'dng', 'raf', 'orf', 'rw2'] as const;
export const VIDEO_EXTS = ['mp4', 'mov', 'm4v'] as const;
export const AUDIO_EXTS = ['m4a', 'mp3', 'wav'] as const;
export const DOC_EXTS = ['pdf', 'txt'] as const;
export const BOOK_EXTS = ['epub'] as const;

/** RAW 的「同名伴侣」：有这几种之一就不再导 RAW */
const RAW_COMPANION_EXTS = new Set(['jpg', 'jpeg', 'heic']);
/** 只有 mac（sips）能处理的照片格式 */
const MAC_ONLY_PHOTO_EXTS = new Set(['heic', 'heif']);
const SYSTEM_FILE_NAMES = new Set(['thumbs.db', 'desktop.ini']);
/** unsupported 明细最多列几个扩展名 */
const DETAIL_MAX = 6;

export type ScanPlatform = 'darwin' | 'win32' | 'linux';
export type ScanCategoryKind = 'photo' | 'video' | 'audio' | 'doc' | 'book' | 'file';
export type ScanSkipReason = 'system' | 'duplicate' | 'rawWithJpg' | 'unsupported' | 'unsupportedOnPlatform';

export interface ScanEntry {
  /** 相对所选根目录的路径（已递归，含子文件夹） */
  relPath: string;
  size: number;
  mtimeMs: number;
}

export interface ScanExisting {
  /** photos.source_path（全库） */
  sourcePaths: Set<string>;
  /** `${basename}\u0000${size}`（全库 photos） */
  nameSizeKeys: Set<string>;
  /** books.file_path */
  bookPaths: Set<string>;
}

export interface ScanCategory {
  kind: ScanCategoryKind;
  count: number;
  /** 绝对路径 */
  files: string[];
}

export interface ScanSkip {
  reason: ScanSkipReason;
  count: number;
  /** 明细，比如 'ZIP · PSD' 或 '.DS_Store'；没有可列的为空串 */
  detail: string;
}

export interface ScanPlan {
  /** 只含 count>0 的，顺序 photo, video, audio, doc, book */
  categories: ScanCategory[];
  /** 照片绝对路径 → 配对的 mov 绝对路径 */
  livePairs: Record<string, string>;
  skips: ScanSkip[];
}

const CATEGORY_ORDER: ScanCategoryKind[] = ['photo', 'video', 'audio', 'doc', 'book', 'file'];
const SKIP_ORDER: ScanSkipReason[] = ['system', 'duplicate', 'rawWithJpg', 'unsupportedOnPlatform', 'unsupported'];

const PHOTO_SET = new Set<string>(PHOTO_EXTS);
const RAW_SET = new Set<string>(RAW_EXTS);
const EXT_KIND = new Map<string, ScanCategoryKind>();
for (const e of [...PHOTO_EXTS, ...RAW_EXTS]) EXT_KIND.set(e, 'photo');
for (const e of VIDEO_EXTS) EXT_KIND.set(e, 'video');
for (const e of AUDIO_EXTS) EXT_KIND.set(e, 'audio');
for (const e of DOC_EXTS) EXT_KIND.set(e, 'doc');
for (const e of BOOK_EXTS) EXT_KIND.set(e, 'book');

/** 小写扩展名（不带点）；没有扩展名为空串 */
export function extOf(name: string): string {
  const i = name.lastIndexOf('.');
  return i > 0 ? name.slice(i + 1).toLowerCase() : '';
}

/** RAW 扩展名判断（大小写不敏感），给导入管线复用 */
export function isRawExt(ext: string): boolean {
  return RAW_SET.has(ext.toLowerCase());
}

/** 照片名去重键：`${basename}\u0000${size}` */
export function nameSizeKey(basename: string, size: number): string {
  return `${basename}\u0000${size}`;
}

function stemOf(name: string): string {
  const i = name.lastIndexOf('.');
  return (i > 0 ? name.slice(0, i) : name).toLowerCase();
}

interface Item {
  abs: string;
  base: string;
  /** 同目录分组键：目录（小写）+ 文件名主干（小写） */
  pairKey: string;
  ext: string;
  size: number;
  segments: string[];
}

export function buildScanPlan(
  entries: ScanEntry[],
  existing: ScanExisting,
  platform: ScanPlatform,
  rootAbs: string,
): ScanPlan {
  const sep = platform === 'win32' ? '\\' : '/';
  const root = rootAbs.replace(/[\\/]+$/, '');

  const items: Item[] = entries.map(e => {
    const segments = e.relPath.split(/[\\/]+/).filter(Boolean);
    const base = segments[segments.length - 1] ?? '';
    const dir = segments.slice(0, -1).join('/').toLowerCase();
    const abs = root ? [root, ...segments].join(sep) : e.relPath;
    return { abs, base, pairKey: `${dir}\u0000${stemOf(base)}`, ext: extOf(base), size: e.size, segments };
  });

  const files: Record<ScanCategoryKind, string[]> = { photo: [], video: [], audio: [], doc: [], book: [], file: [] };
  const skipCount: Record<ScanSkipReason, number> = {
    system: 0, duplicate: 0, rawWithJpg: 0, unsupported: 0, unsupportedOnPlatform: 0,
  };
  const skipDetail: Record<ScanSkipReason, string[]> = {
    system: [], duplicate: [], rawWithJpg: [], unsupported: [], unsupportedOnPlatform: [],
  };
  const skip = (reason: ScanSkipReason, detail?: string) => {
    skipCount[reason]++;
    if (detail && !skipDetail[reason].includes(detail)) skipDetail[reason].push(detail);
  };

  // 同目录同名的扩展名集合：判 RAW 伴侣与 Live 配对都用它
  const extsByPair = new Map<string, Set<string>>();
  const isSystem = (it: Item) => {
    if (it.segments.slice(0, -1).some(s => s.startsWith('.'))) return true;
    return it.base.startsWith('.') || SYSTEM_FILE_NAMES.has(it.base.toLowerCase());
  };
  const systemDetail = (it: Item) => it.segments.find(s => s.startsWith('.')) ?? it.base;

  const kept: Item[] = [];
  for (const it of items) {
    if (isSystem(it)) {
      skip('system', systemDetail(it));
      continue;
    }
    kept.push(it);
    let set = extsByPair.get(it.pairKey);
    if (!set) extsByPair.set(it.pairKey, (set = new Set()));
    set.add(it.ext);
  }

  /** 照片的去向：导入（null）或跳过原因 + 明细 */
  const photoOutcome = new Map<Item, { reason: ScanSkipReason; detail: string } | null>();
  const importedPhotoByPair = new Map<string, Item>();
  const skippedPhotoByPair = new Map<string, { reason: ScanSkipReason; detail: string }>();

  for (const it of kept) {
    const kind = EXT_KIND.get(it.ext);
    if (kind !== 'photo') continue;
    let outcome: { reason: ScanSkipReason; detail: string } | null = null;
    const siblings = extsByPair.get(it.pairKey)!;
    if (RAW_SET.has(it.ext)) {
      if ([...siblings].some(e => RAW_COMPANION_EXTS.has(e))) {
        outcome = { reason: 'rawWithJpg', detail: it.ext.toUpperCase() };
      } else if (platform !== 'darwin') {
        outcome = { reason: 'unsupportedOnPlatform', detail: 'RAW' };
      }
    } else if (MAC_ONLY_PHOTO_EXTS.has(it.ext) && platform !== 'darwin') {
      outcome = { reason: 'unsupportedOnPlatform', detail: it.ext.toUpperCase() };
    }
    if (!outcome && (existing.sourcePaths.has(it.abs) || existing.nameSizeKeys.has(nameSizeKey(it.base, it.size)))) {
      outcome = { reason: 'duplicate', detail: '' };
    }
    photoOutcome.set(it, outcome);
    if (!outcome) {
      if (!importedPhotoByPair.has(it.pairKey)) importedPhotoByPair.set(it.pairKey, it);
    } else if (!skippedPhotoByPair.has(it.pairKey)) {
      skippedPhotoByPair.set(it.pairKey, outcome);
    }
  }

  const livePairs: Record<string, string> = {};
  for (const it of kept) {
    const kind = EXT_KIND.get(it.ext);
    if (!kind) {
      skip('unsupported', it.ext ? it.ext.toUpperCase() : undefined);
      continue;
    }
    if (kind === 'photo') {
      const outcome = photoOutcome.get(it);
      if (outcome) skip(outcome.reason, outcome.detail);
      else files.photo.push(it.abs);
      continue;
    }
    if (it.ext === 'mov') {
      const siblings = extsByPair.get(it.pairKey)!;
      if ([...siblings].some(e => PHOTO_SET.has(e) || RAW_SET.has(e))) {
        const photo = importedPhotoByPair.get(it.pairKey);
        if (photo && !livePairs[photo.abs]) {
          livePairs[photo.abs] = it.abs;
          continue;
        }
        const outcome = skippedPhotoByPair.get(it.pairKey);
        if (!photo && outcome) {
          skip(outcome.reason, outcome.detail);
          continue;
        }
      }
    }
    if (existing.bookPaths.has(it.abs)) {
      skip('duplicate');
      continue;
    }
    files[kind].push(it.abs);
  }

  const categories: ScanCategory[] = CATEGORY_ORDER
    .filter(kind => files[kind].length > 0)
    .map(kind => ({ kind, count: files[kind].length, files: files[kind] }));

  const skips: ScanSkip[] = SKIP_ORDER
    .filter(reason => skipCount[reason] > 0)
    .map(reason => {
      const list = skipDetail[reason];
      const detail = list.slice(0, DETAIL_MAX).join(' · ') + (list.length > DETAIL_MAX ? ' …' : '');
      return { reason, count: skipCount[reason], detail };
    });

  return { categories, livePairs, skips };
}

/**
 * 放进主题文件夹的清点：任何格式都收，只跳过系统文件。不看照片集的那些规则（RAW 伴侣、Live 配对、已导入），
 * 查重交给导入时按内容比。认不出的扩展名归 file。
 */
export function buildFilesPlan(entries: ScanEntry[], platform: ScanPlatform, rootAbs: string): ScanPlan {
  const sep = platform === 'win32' ? '\\' : '/';
  const root = rootAbs.replace(/[\\/]+$/, '');
  const files: Record<ScanCategoryKind, string[]> = { photo: [], video: [], audio: [], doc: [], book: [], file: [] };
  const hidden: string[] = [];
  let hiddenCount = 0;
  for (const entry of entries) {
    const segments = entry.relPath.split(/[\\/]+/).filter(Boolean);
    const base = segments[segments.length - 1] ?? '';
    const dot = segments.find(s => s.startsWith('.'));
    if (dot || SYSTEM_FILE_NAMES.has(base.toLowerCase())) {
      hiddenCount++;
      const detail = dot ?? base;
      if (!hidden.includes(detail) && hidden.length < DETAIL_MAX) hidden.push(detail);
      continue;
    }
    files[EXT_KIND.get(extOf(base)) ?? 'file'].push(root ? [root, ...segments].join(sep) : entry.relPath);
  }
  return {
    categories: CATEGORY_ORDER.filter(kind => files[kind].length > 0).map(kind => ({ kind, count: files[kind].length, files: files[kind] })),
    livePairs: {},
    skips: hiddenCount > 0 ? [{ reason: 'system', count: hiddenCount, detail: hidden.join(', ') }] : [],
  };
}
