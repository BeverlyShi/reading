/**
 * 文字版的磁盘端：按资料 ID 落 `.reading/texts/<id>.md`、覆盖写、删除（没有不报错）、列出已有的、
 * 重新生成（生成不了不动旧的，书不在了顺手删）。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import type { BookTextSource } from '../../tools/bookText.js';
import {
  BOOK_TEXTS_DIR,
  bookTextPath,
  hasBookText,
  listBookTextIds,
  refreshBookText,
  removeBookText,
  writeBookText,
} from '../bookTexts.js';

const roots: string[] = [];
function tmpRoot(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'book-texts-'));
  roots.push(root);
  return root;
}
afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

function source(books: Record<string, { format: string; pages?: string[] }>): BookTextSource {
  return {
    book: async id => (books[id] ? { id, title: id, format: books[id].format, relPath: `a/${id}.pdf` } : null),
    pages: async id => (books[id]?.pages ?? []).map((text, i) => ({ page: i + 1, text, hasText: text.length > 0 })),
    chapters: async () => [],
    transcript: async () => null,
  };
}

describe('文字版写盘', () => {
  it('落在 .reading/texts/<id>.md，覆盖写，列得出来，删得掉', async () => {
    const root = tmpRoot();
    expect(await listBookTextIds(root)).toEqual([]);
    await writeBookText(root, 'b-1', 'one');
    await writeBookText(root, 'b-1', 'two');
    expect(bookTextPath(root, 'b-1')).toBe(path.join(root, BOOK_TEXTS_DIR, 'b-1.md'));
    expect(fs.readFileSync(bookTextPath(root, 'b-1'), 'utf8')).toBe('two');
    expect(fs.readdirSync(path.join(root, BOOK_TEXTS_DIR))).toEqual(['b-1.md']);
    expect(await listBookTextIds(root)).toEqual(['b-1']);
    expect(await hasBookText(root, 'b-1')).toBe(true);
    await removeBookText(root, 'b-1');
    expect(await hasBookText(root, 'b-1')).toBe(false);
    await expect(removeBookText(root, 'b-1')).resolves.toBeUndefined();
  });

  it('资料 ID 拼不出别的路径', async () => {
    const root = tmpRoot();
    await expect(writeBookText(root, '../x', 'bad')).rejects.toThrow();
  });
});

describe('refreshBookText', () => {
  it('能生成就写；扫描版不写、也不动旧的；书不在了顺手删', async () => {
    const root = tmpRoot();
    const src = source({ ok: { format: 'pdf', pages: ['字'] }, scan: { format: 'pdf', pages: ['', ''] } });
    expect(await refreshBookText(root, src, 'ok', { lang: 'zh' })).toEqual({ status: 'written' });
    expect(fs.readFileSync(bookTextPath(root, 'ok'), 'utf8')).toContain('[第 1 页]\n字');

    await writeBookText(root, 'scan', 'old');
    expect(await refreshBookText(root, src, 'scan', { lang: 'zh' })).toEqual({ status: 'skipped', reason: 'scanned' });
    expect(fs.readFileSync(bookTextPath(root, 'scan'), 'utf8')).toBe('old');

    await writeBookText(root, 'gone', 'old');
    expect(await refreshBookText(root, src, 'gone', { lang: 'zh' })).toEqual({ status: 'skipped', reason: 'not_found' });
    expect(await hasBookText(root, 'gone')).toBe(false);
  });
});
