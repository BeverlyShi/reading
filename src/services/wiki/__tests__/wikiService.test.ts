// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { sortWikiTree, validateWikiRel, type WikiEntry } from '../wikiService';

const file = (relPath: string): WikiEntry => ({
  relPath,
  name: relPath.split('/').pop()!,
  isDir: false,
});
const dir = (relPath: string): WikiEntry => ({
  relPath,
  name: relPath.split('/').pop()!,
  isDir: true,
});

describe('validateWikiRel', () => {
  it('放行根下与子目录里的 .md', () => {
    expect(validateWikiRel('overview.md')).toBe(true);
    expect(validateWikiRel('concepts/attention-mechanism.md')).toBe(true);
    expect(validateWikiRel('CLAUDE.md')).toBe(true);
  });

  it('拒绝上跳路径', () => {
    expect(validateWikiRel('../secret.md')).toBe(false);
    expect(validateWikiRel('concepts/../../secret.md')).toBe(false);
    expect(validateWikiRel('./a.md')).toBe(false);
  });

  it('拒绝绝对路径', () => {
    expect(validateWikiRel('/etc/passwd.md')).toBe(false);
    expect(validateWikiRel('C:/x.md')).toBe(false);
    expect(validateWikiRel('\\\\server\\x.md')).toBe(false);
  });

  it('拒绝非 .md 与空路径', () => {
    expect(validateWikiRel('notes.txt')).toBe(false);
    expect(validateWikiRel('concepts')).toBe(false);
    expect(validateWikiRel('')).toBe(false);
    expect(validateWikiRel('   ')).toBe(false);
  });
});

describe('sortWikiTree', () => {
  it('目录在前、CLAUDE.md 置顶、其余按名称（残留 log.md 只是普通文件）', () => {
    const sorted = sortWikiTree([
      file('zeta.md'),
      file('CLAUDE.md'),
      file('log.md'),
      dir('sources'),
      dir('questions'),
      file('alpha.md'),
    ]);
    expect(sorted.map(e => e.name)).toEqual([
      'questions', 'sources',
      'CLAUDE.md',
      'alpha.md', 'log.md', 'zeta.md',
    ]);
  });

  it('不改原数组', () => {
    const input = [file('b.md'), file('a.md')];
    sortWikiTree(input);
    expect(input.map(e => e.name)).toEqual(['b.md', 'a.md']);
  });
});
