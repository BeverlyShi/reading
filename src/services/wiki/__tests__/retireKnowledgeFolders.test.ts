import { describe, expect, it } from 'vitest';
import { SEED_CLAUDE, SEED_CLAUDE_EN } from '@reading/core/wiki/seed';
import { parsePage } from '../frontmatter';
import { retiredClaudeMd, retiredPageText, retireKnowledgeFolders, type RetireKnowledgeFoldersPorts } from '../retireKnowledgeFolders';

function fakeDisk(files: Record<string, string>, dirs: string[]) {
  const disk = new Map(Object.entries(files));
  const folders = new Set(dirs);
  const commits: string[] = [];
  const ports: RetireKnowledgeFoldersPorts = {
    listTree: async () => [
      ...[...folders].map(relPath => ({ relPath, name: relPath, isDir: true })),
      ...[...disk.keys()].map(relPath => ({ relPath, name: relPath, isDir: false })),
    ] as any,
    readFile: async rel => {
      const text = disk.get(rel);
      if (text === undefined) throw new Error('missing');
      return text;
    },
    writeFile: async (rel, content) => { disk.set(rel, content); },
    removeEmptyDir: async dir => {
      if ([...disk.keys()].some(rel => rel.startsWith(`${dir}/`))) return false;
      return folders.delete(dir);
    },
    commit: async message => { commits.push(message); },
  };
  return { disk, folders, commits, ports };
}

describe('retireKnowledgeFolders', () => {
  it('空的老文件夹删掉，有内容的留着；没写 type 的页补成概念，写了的不动', async () => {
    const { disk, folders, commits, ports } = fakeDisk({
      '甲/主题.md': '',
      '乙/主题.md': '',
      '乙/概念与实体/没写类型.md': '正文',
      '乙/概念与实体/实体.md': '---\ntype: entity\n---\n正文',
      '乙/概念与实体/概念.md': '---\ntype: concept\n---\n正文',
    }, ['甲', '甲/概念与实体', '乙', '乙/概念与实体', '待整理', '待整理/概念与实体']);

    expect(await retireKnowledgeFolders(ports)).toBe(true);

    expect(folders.has('甲/概念与实体')).toBe(false);
    expect(folders.has('待整理/概念与实体')).toBe(false);
    expect(folders.has('乙/概念与实体')).toBe(true);
    expect(parsePage(disk.get('乙/概念与实体/没写类型.md')!).meta.type).toBe('concept');
    expect(disk.get('乙/概念与实体/实体.md')).toBe('---\ntype: entity\n---\n正文');
    expect(disk.get('乙/概念与实体/概念.md')).toBe('---\ntype: concept\n---\n正文');
    expect(commits).toHaveLength(1);
  });

  it('不是主题的文件夹、更深层的同名文件夹都不碰', async () => {
    const { disk, folders, commits, ports } = fakeDisk({
      '甲/主题.md': '',
      '甲/论文/概念与实体/笔记.md': '正文',
      '散文件夹/概念与实体/笔记.md': '正文',
    }, ['甲', '甲/论文', '甲/论文/概念与实体', '散文件夹', '散文件夹/概念与实体']);

    expect(await retireKnowledgeFolders(ports)).toBe(false);

    expect(disk.get('甲/论文/概念与实体/笔记.md')).toBe('正文');
    expect(disk.get('散文件夹/概念与实体/笔记.md')).toBe('正文');
    expect(folders.has('甲/论文/概念与实体')).toBe(true);
    expect(commits).toHaveLength(0);
  });

  it('原文快照不是页面，不补类型', () => {
    expect(retiredPageText('---\ntype: source\n---\n')).toBeNull();
  });
});

describe('retiredClaudeMd', () => {
  it('只换那几句老规则，别的内容原样；已经是新规则返回 null', () => {
    const old = '# 我改过的标题\n\n- `<主题>/概念与实体/`：每个主题固定一个。概念页与实体页放这里，页头写 `type: concept` 或 `type: entity`（不写按概念算）。概念页写分歧。\n';
    const next = retiredClaudeMd(old)!;
    expect(next).toContain('# 我改过的标题');
    expect(next).toContain('概念页写分歧。');
    expect(next).not.toContain('概念与实体/');
    expect(retiredClaudeMd(next)).toBeNull();
  });

  it('新版种子规范不提固定文件夹了，不用再换', () => {
    expect(SEED_CLAUDE).not.toContain('概念与实体/');
    expect(SEED_CLAUDE_EN).not.toContain('概念与实体/');
    expect(retiredClaudeMd(SEED_CLAUDE)).toBeNull();
    expect(retiredClaudeMd(SEED_CLAUDE_EN)).toBeNull();
  });
});
