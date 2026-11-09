/**
 * photos/scan.ts — 导入前的清点：把选中的文件 / 文件夹递归展开、查库里已有的，交给
 * core 的 buildScanPlan 分类（规则见 packages/core/src/photos/scanPlan.ts）。
 *
 * 多个选择项先求公共上级目录当根，条目路径都相对它；Windows 跨盘选择找不到公共上级时根为空串，
 * 条目直接用绝对路径。符号链接只当普通条目看、不跟进去（防目录环）。
 *
 * 去重查的是全库（一张照片只在一个照片集里），所以命令参数里的 topicBookIds 目前不用。
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { buildFilesPlan, buildScanPlan, type ScanEntry, type ScanExisting, type ScanPlan, type ScanPlatform } from '@reading/core/photos/scanPlan';
import { tr } from '@reading/core/uiLang';
import { registerCommand } from '../commands';
import { enqueue, executor } from '../db';

export interface ScanResult {
  plan: ScanPlan;
  /** 选中的目录（绝对路径） */
  roots: string[];
  /** 第一个目录的名字；没有目录时「照片 YYYY-MM-DD」 */
  suggestedName: string;
  /** books 里 format='photos' 且 file_path = 第一个目录的照片集（同一文件夹再导并入它） */
  existingAlbumId: string | null;
  /** 视频类文件的修改时间（ms），按绝对路径；照片集登记视频时当拍摄时间用 */
  mtimes: Record<string, number>;
}

function platform(): ScanPlatform {
  return process.platform === 'darwin' || process.platform === 'win32' ? process.platform : 'linux';
}

/** 递归列出目录下的文件（绝对路径 + 大小 + 修改时间）；读不了的子目录跳过 */
async function walk(dir: string, out: Array<{ abs: string; size: number; mtimeMs: number }>): Promise<void> {
  let dirents;
  try {
    dirents = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const d of dirents) {
    const abs = path.join(dir, d.name);
    if (d.isDirectory()) {
      await walk(abs, out);
    } else if (d.isFile() || d.isSymbolicLink()) {
      const st = await fs.stat(abs).catch(() => null);
      if (st?.isFile()) out.push({ abs, size: st.size, mtimeMs: st.mtimeMs });
    }
  }
}

function contains(root: string, p: string): boolean {
  const rel = path.relative(root, p);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/** 公共上级目录；跨盘（Windows）没有时返回空串 */
function commonRoot(dirs: string[]): string {
  if (dirs.length === 0) return '';
  let root = dirs[0];
  for (const d of dirs.slice(1)) {
    while (!contains(root, d)) {
      const parent = path.dirname(root);
      if (parent === root) return '';
      root = parent;
    }
  }
  return root;
}

function todayName(): string {
  const d = new Date();
  const ymd = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  return tr(`照片 ${ymd}`, `Photos ${ymd}`);
}

async function loadExisting(): Promise<ScanExisting> {
  return enqueue(async () => {
    const ex = executor();
    const photos = await ex.select<Array<{ source_path: string; file_name: string; size_bytes: number }>>(
      'SELECT source_path, file_name, size_bytes FROM photos',
    );
    const books = await ex.select<Array<{ file_path: string }>>('SELECT file_path FROM books');
    return {
      sourcePaths: new Set(photos.map(p => p.source_path)),
      nameSizeKeys: new Set(photos.map(p => `${p.file_name}\u0000${p.size_bytes}`)),
      bookPaths: new Set(books.map(b => b.file_path)),
    };
  });
}

/** album = 照片集的清点规则；files = 放进主题文件夹，任何格式都收，查重交给导入时按内容比 */
export type ScanMode = 'album' | 'files';

export async function scanImportPaths(paths: string[], mode: ScanMode = 'album'): Promise<ScanResult> {
  const files: Array<{ abs: string; size: number; mtimeMs: number }> = [];
  const roots: string[] = [];
  for (const raw of paths) {
    const p = path.resolve(raw);
    const st = await fs.stat(p).catch(() => null);
    if (!st) continue;
    if (st.isDirectory()) {
      roots.push(p);
      await walk(p, files);
    } else if (st.isFile()) {
      files.push({ abs: p, size: st.size, mtimeMs: st.mtimeMs });
    }
  }

  const looseDirs = files.filter(f => !roots.some(r => contains(r, f.abs))).map(f => path.dirname(f.abs));
  const root = commonRoot([...roots, ...looseDirs]);
  const entries: ScanEntry[] = files.map(f => ({
    relPath: root ? path.relative(root, f.abs) : f.abs,
    size: f.size,
    mtimeMs: f.mtimeMs,
  }));

  const plan = mode === 'files'
    ? buildFilesPlan(entries, platform(), root)
    : buildScanPlan(entries, await loadExisting(), platform(), root);

  const mtimeByPath = new Map(files.map(f => [f.abs, f.mtimeMs]));
  const mtimes: Record<string, number> = {};
  for (const abs of plan.categories.find(c => c.kind === 'video')?.files ?? []) {
    const m = mtimeByPath.get(abs);
    if (m != null) mtimes[abs] = Math.round(m);
  }

  let existingAlbumId: string | null = null;
  if (roots.length > 0) {
    const rows = await enqueue(() =>
      executor().select<Array<{ id: string }>>(
        "SELECT id FROM books WHERE format = 'photos' AND file_path = ? LIMIT 1",
        [roots[0]],
      ),
    );
    existingAlbumId = rows[0]?.id ?? null;
  }

  return {
    plan,
    roots,
    suggestedName: roots.length > 0 ? path.basename(roots[0]) : todayName(),
    existingAlbumId,
    mtimes,
  };
}

registerCommand('scan_import_paths', async a => {
  const paths = Array.isArray(a.paths) ? a.paths.map(String) : [];
  return scanImportPaths(paths, a.mode === 'files' ? 'files' : 'album');
});
