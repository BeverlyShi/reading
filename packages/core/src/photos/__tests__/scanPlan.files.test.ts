import { describe, expect, it } from 'vitest';
import { buildFilesPlan } from '../scanPlan.js';

const entry = (relPath: string) => ({ relPath, size: 1, mtimeMs: 1 });

describe('buildFilesPlan', () => {
  it('任何格式都收，认不出的归 file', () => {
    const plan = buildFilesPlan([entry('a.docx'), entry('b.jpg'), entry('c.cr2'), entry('d.zip'), entry('e')], 'darwin', '/r');
    expect(plan.categories.map((c: { kind: string; count: number }) => [c.kind, c.count])).toEqual([['photo', 2], ['file', 3]]);
    expect(plan.categories[1].files).toContain('/r/a.docx');
  });

  it('只跳过系统文件和隐藏目录', () => {
    const plan = buildFilesPlan([entry('.DS_Store'), entry('.git/x.txt'), entry('Thumbs.db'), entry('ok.pdf')], 'darwin', '/r');
    expect(plan.categories).toEqual([{ kind: 'doc', count: 1, files: ['/r/ok.pdf'] }]);
    expect(plan.skips[0]).toMatchObject({ reason: 'system', count: 3 });
  });

  it('同名 RAW 和 JPG、Live Photo 的 mov 都不按照片集规则处理', () => {
    const plan = buildFilesPlan([entry('a.jpg'), entry('a.cr2'), entry('a.mov')], 'win32', 'C:\\r');
    expect(plan.categories.map((c: { kind: string; count: number }) => [c.kind, c.count])).toEqual([['photo', 2], ['video', 1]]);
    expect(plan.livePairs).toEqual({});
  });
});
