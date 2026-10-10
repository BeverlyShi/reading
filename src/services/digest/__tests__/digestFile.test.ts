/**
 * digestFile.test.ts — 速递文件：页头解析、用户编辑写回只动 edited_by_user、日期工具、列日期只认 digests/YYYY-MM-DD.md。
 */
import { describe, expect, it, vi } from 'vitest';

const tree = vi.hoisted(() => ({ entries: [] as Array<{ relPath: string; name: string; isDir: boolean }> }));
vi.mock('@/services/wiki/wikiService', () => ({
  listTree: async () => tree.entries,
  readFile: vi.fn(),
  writeFile: vi.fn(),
}));

import {
  dateStart, listDigestDates, localDate, monthDayLabel, parseDigest, serializeEditedDigest, shiftDate,
} from '../digestFile';

const TEXT = `---
kind: digest
date: 2026-10-09
window_start: 2026-10-08T00:00:00.000Z
window_end: 2026-10-09T00:00:00.000Z
generated_at: 2026-10-09T00:03:00.000Z
generator: claude-scheduled
edited_by_user: false
---

今天的重点[[feed:abc]]。

## AI科技
一段[[feed:def]]
`;

describe('parseDigest / serializeEditedDigest', () => {
  it('读页头字段，正文去掉开头空行', () => {
    const doc = parseDigest('2026-10-09', TEXT);
    expect(doc.meta).toMatchObject({
      date: '2026-10-09',
      windowStart: Date.parse('2026-10-08T00:00:00.000Z'),
      windowEnd: Date.parse('2026-10-09T00:00:00.000Z'),
      generatedAt: Date.parse('2026-10-09T00:03:00.000Z'),
      generator: 'claude-scheduled',
      editedByUser: false,
    });
    expect(doc.body.startsWith('今天的重点')).toBe(true);
  });

  it('用户编辑写回：只把 edited_by_user 置 true，其余页头原样；没有这一行就补上', () => {
    const doc = parseDigest('2026-10-09', TEXT);
    const out = serializeEditedDigest(doc, '改过的正文');
    expect(out).toContain('edited_by_user: true');
    expect(out).not.toContain('edited_by_user: false');
    expect(out).toContain('generator: claude-scheduled');
    expect(out.endsWith('---\n改过的正文\n')).toBe(true);
    expect(parseDigest('2026-10-09', out).meta.editedByUser).toBe(true);

    const bare = parseDigest('2026-10-09', '---\nkind: digest\n---\n正文\n');
    expect(serializeEditedDigest(bare, '新')).toBe('---\nkind: digest\nedited_by_user: true\n---\n新\n');
  });
});

describe('日期工具', () => {
  it('本地日期、挪天（跨月）、零点、月日标签', () => {
    expect(localDate(new Date(2026, 9, 9, 23, 59).getTime())).toBe('2026-10-09');
    expect(shiftDate('2026-10-01', -1)).toBe('2026-09-30');
    expect(shiftDate('2026-12-31', 1)).toBe('2027-01-01');
    expect(dateStart('2026-10-09')).toBe(new Date(2026, 9, 9).getTime());
    expect(monthDayLabel('2026-10-09')).toBe('10月9日');
  });

  it('列日期：只认 digests/ 下 YYYY-MM-DD.md，旧 → 新', async () => {
    tree.entries = [
      { relPath: 'digests', name: 'digests', isDir: true },
      { relPath: 'digests/2026-10-09.md', name: '2026-10-09.md', isDir: false },
      { relPath: 'digests/2026-10-07.md', name: '2026-10-07.md', isDir: false },
      { relPath: 'digests/草稿.md', name: '草稿.md', isDir: false },
      { relPath: '输出/2026-10-08.md', name: '2026-10-08.md', isDir: false },
    ];
    expect(await listDigestDates('/w')).toEqual(['2026-10-07', '2026-10-09']);
  });
});
