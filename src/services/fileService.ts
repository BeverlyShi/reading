import type { ParseSource } from './parsers/base';
import { PHOTO_EXTS, RAW_EXTS } from '@reading/core/photos/scanPlan';
import { isDesktop } from './env';
import i18n from '@/i18n';

// ── 受支持的导入扩展名（BEV-214）──────────────────────────────────────────────
// 文本类（走 epub/pdf/txt 解析器）+ 媒体类（走 MediaParser 转写）。冷门容器（mkv/webm 等）
// 不在此列 → 文件对话框不展示；万一经浏览器 accept/拖拽混入，由 ImportModal 用 isSupportedImportPath 拦下并提示。
// txt 复用 article 格式落库（见 parsers/txt.ts），导入弹窗与对话内导入同步解锁。
export const BOOK_EXTENSIONS = ['epub', 'pdf', 'txt'] as const;
export const MEDIA_EXTENSIONS = ['mp4', 'mov', 'm4a', 'mp3', 'wav'] as const;
export const SUPPORTED_IMPORT_EXTENSIONS: readonly string[] = [...BOOK_EXTENSIONS, ...MEDIA_EXTENSIONS];
/** 照片（含 RAW）：只走照片集的清点流程，不进 importBooks */
export const PHOTO_IMPORT_EXTENSIONS: readonly string[] = [...PHOTO_EXTS, ...RAW_EXTS];

/** 没有解析器的本地文件落成哪种 format：图片一张一行，其余只存放 */
export function plainFileFormat(path: string): 'image' | 'file' {
  return PHOTO_IMPORT_EXTENSIONS.includes(getExtension(path)) ? 'image' : 'file';
}

/**
 * 文件夹导入时，这个文件相对落点的子目录：保留原来的结构，选中的文件夹本身也算一层（`照片/京都/1.jpg` → `照片/京都`）。
 * 不在任何选中文件夹里的散文件返回空串。路径只做字符串处理，`/` 和 `\\` 都认。
 */
export function importSubDir(file: string, roots: readonly string[]): string {
  const norm = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '');
  const path = norm(file);
  for (const raw of roots) {
    const root = norm(raw);
    if (!path.startsWith(`${root}/`)) continue;
    const name = root.slice(root.lastIndexOf('/') + 1);
    const inner = path.slice(root.length + 1).split('/').slice(0, -1);
    return [name, ...inner].join('/');
  }
  return '';
}

/** 路径扩展名是否受支持（URL 视为受支持，走文章解析器）。 */
export function isSupportedImportPath(path: string): boolean {
  if (path.startsWith('http://') || path.startsWith('https://')) return true;
  return SUPPORTED_IMPORT_EXTENSIONS.includes(getExtension(path));
}

export async function pickEpubFiles(): Promise<ParseSource[]> {
  if (isDesktop()) {
    const { openDialog: open } = await import('@/platform');
    const result = await open({
      multiple: true,
      filters: [{ name: 'EPUB', extensions: ['epub'] }],
    });
    if (!result) return [];
    const paths = Array.isArray(result) ? result : [result];
    return paths.map(path => ({ type: 'path', path }) satisfies ParseSource);
  }

  // Browser fallback: native file input
  return new Promise(resolve => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.epub';
    input.multiple = true;

    let settled = false;
    const settle = (sources: ParseSource[]) => {
      if (settled) return;
      settled = true;
      resolve(sources);
    };

    input.addEventListener('change', () => {
      const files = Array.from(input.files ?? []);
      settle(files.map(file => ({ type: 'file', file, path: file.name }) satisfies ParseSource));
    });

    const onWindowFocus = () => {
      window.removeEventListener('focus', onWindowFocus);
      setTimeout(() => settle([]), 300);
    };
    window.addEventListener('focus', onWindowFocus);

    input.click();
  });
}

export async function pickBookFiles(): Promise<ParseSource[]> {
  if (isDesktop()) {
    const { openDialog: open } = await import('@/platform');
    const result = await open({
      multiple: true,
      filters: [
        // 一个「全部支持」项让用户一次看到所有可选类型，再按类别细分
        { name: i18n.t('import:filePicker.supported'), extensions: [...BOOK_EXTENSIONS, ...MEDIA_EXTENSIONS] },
        { name: i18n.t('import:filePicker.ebooks'), extensions: [...BOOK_EXTENSIONS] },
        { name: i18n.t('import:filePicker.media'), extensions: [...MEDIA_EXTENSIONS] },
      ],
    });
    if (!result) return [];
    const paths = Array.isArray(result) ? result : [result];
    return paths.map(path => ({ type: 'path', path }) satisfies ParseSource);
  }

  return new Promise(resolve => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = [...BOOK_EXTENSIONS, ...MEDIA_EXTENSIONS].map(e => '.' + e).join(',');
    input.multiple = true;

    let settled = false;
    const settle = (sources: ParseSource[]) => {
      if (settled) return;
      settled = true;
      resolve(sources);
    };

    input.addEventListener('change', () => {
      const files = Array.from(input.files ?? []);
      settle(files.map(file => ({ type: 'file', file, path: file.name }) satisfies ParseSource));
    });

    const onWindowFocus = () => {
      window.removeEventListener('focus', onWindowFocus);
      setTimeout(() => settle([]), 300);
    };
    window.addEventListener('focus', onWindowFocus);

    input.click();
  });
}

/**
 * 导入弹窗选文件 / 文件夹：桌面版文件与文件夹同时可选（mac），返回绝对路径，交给清点；
 * 浏览器回退沿用隐藏 input，只返回文件名（照片集流程在浏览器里不可用）。
 */
export async function pickImportPaths(opts: { anyFormat?: boolean } = {}): Promise<string[]> {
  if (isDesktop()) {
    const { openDialog: open } = await import('@/platform');
    const result = await open({
      multiple: true,
      allowDirectories: true,
      filters: [
        ...(opts.anyFormat ? [{ name: i18n.t('import:filePicker.all'), extensions: ['*'] }] : []),
        {
          name: i18n.t('import:filePicker.supported'),
          extensions: [...BOOK_EXTENSIONS, ...MEDIA_EXTENSIONS, ...PHOTO_IMPORT_EXTENSIONS],
        },
        { name: i18n.t('import:filePicker.ebooks'), extensions: [...BOOK_EXTENSIONS] },
        { name: i18n.t('import:filePicker.media'), extensions: [...MEDIA_EXTENSIONS] },
        { name: i18n.t('import:filePicker.photos'), extensions: [...PHOTO_IMPORT_EXTENSIONS] },
      ],
    });
    if (!result) return [];
    return Array.isArray(result) ? result : [result];
  }
  const sources = await pickBookFiles();
  return sources.map(s => s.path);
}

export function getExtension(filePath: string): string {
  return filePath.split('.').pop()?.toLowerCase() ?? '';
}

export function getFileName(filePath: string): string {
  return filePath.split(/[/\\]/).pop() ?? filePath;
}
