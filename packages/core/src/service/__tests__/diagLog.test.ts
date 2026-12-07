// @vitest-environment node
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DiagLog, sanitize, sqlShape } from '../node/diagLog.js';

let dir: string;
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'diaglog-'));
});
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true });
});

const at = (iso: string) => () => new Date(iso);

describe('DiagLog', () => {
  it('按本地日期写 NDJSON，一条一行', async () => {
    const log = new DiagLog({ dir, now: at('2026-12-05T10:00:00') });
    await log.write({ kind: 'longtask', ms: 120 });
    await log.write({ kind: 'slow-command', name: 'wiki_scan', ms: 1500 });
    const files = await log.list();
    expect(files).toEqual(['diag-2026-12-05.ndjson']);
    const lines = (await fs.readFile(path.join(dir, files[0]), 'utf8')).trim().split('\n').map(l => JSON.parse(l));
    expect(lines.map(l => l.kind)).toEqual(['longtask', 'slow-command']);
    expect(lines[1]).toMatchObject({ name: 'wiki_scan', ms: 1500 });
    expect(lines[0].ts).toBeDefined();
  });

  it('超过保留天数的文件会被清掉，别的文件不动', async () => {
    for (const d of ['2026-11-20', '2026-11-28', '2026-12-04']) await fs.writeFile(path.join(dir, `diag-${d}.ndjson`), '{}\n');
    await fs.writeFile(path.join(dir, 'other.txt'), 'x');
    const log = new DiagLog({ dir, keepDays: 7, now: at('2026-12-05T10:00:00') });
    expect(await log.prune()).toBe(1);
    expect((await fs.readdir(dir)).sort()).toEqual(['diag-2026-11-28.ndjson', 'diag-2026-12-04.ndjson', 'other.txt']);
  });

  it('单日超过上限后只留一条 truncated', async () => {
    const log = new DiagLog({ dir, maxBytesPerDay: 300, now: at('2026-12-05T10:00:00') });
    for (let i = 0; i < 20; i++) await log.write({ kind: 'longtask', ms: i });
    const lines = (await fs.readFile(log.fileFor(new Date('2026-12-05T10:00:00')), 'utf8')).trim().split('\n');
    expect(JSON.parse(lines[lines.length - 1]).kind).toBe('truncated');
    expect(lines.filter(l => l.includes('truncated'))).toHaveLength(1);
  });

  it('导出：环境信息一行打头，后面按日期从旧到新接上', async () => {
    await fs.writeFile(path.join(dir, 'diag-2026-12-04.ndjson'), '{"kind":"a"}\n');
    await fs.writeFile(path.join(dir, 'diag-2026-12-03.ndjson'), '{"kind":"b"}\n');
    const log = new DiagLog({ dir, now: at('2026-12-05T10:00:00') });
    const text = await log.exportText({ version: '1.2.3' });
    const lines = text.trim().split('\n').map(l => JSON.parse(l));
    expect(lines[0]).toMatchObject({ kind: 'export-header', version: '1.2.3' });
    expect(lines.slice(1).map(l => l.kind)).toEqual(['b', 'a']);
  });

  it('目录写不了时不抛错', async () => {
    const file = path.join(dir, 'blocker');
    await fs.writeFile(file, '');
    const log = new DiagLog({ dir: path.join(file, 'sub') });
    await expect(log.write({ kind: 'error' })).resolves.toBeUndefined();
    expect(() => log.writeSync({ kind: 'error' })).not.toThrow();
  });
});

describe('sanitize', () => {
  it('截断超长字段、丢掉 undefined 与函数', () => {
    const out = sanitize({ kind: 'error', message: 'x'.repeat(5000), skip: undefined, fn: () => 1, n: 3 });
    expect((out.message as string).length).toBeLessThan(2100);
    expect(out).not.toHaveProperty('skip');
    expect(out).not.toHaveProperty('fn');
    expect(out.n).toBe(3);
  });
});

describe('sqlShape', () => {
  it('只留动词与表名', () => {
    expect(sqlShape("SELECT * FROM books WHERE title = 'secret'")).toBe('SELECT books');
    expect(sqlShape('INSERT INTO settings (key, value) VALUES (?, ?)')).toBe('INSERT settings');
    expect(sqlShape('  update  "pages" set x = 1')).toBe('UPDATE pages');
    expect(sqlShape('PRAGMA foreign_keys = ON')).toBe('PRAGMA');
  });
});
