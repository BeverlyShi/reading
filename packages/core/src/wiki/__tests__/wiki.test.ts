/**
 * wiki 磁盘端测试：从 src-tauri/src/wiki.rs 的 Rust 测试逐条搬来。
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  gitEnv,
  checkRelShape,
  safeJoin,
  GITIGNORE_ASSET_PATTERNS,
  GITIGNORE_PATTERNS,
  gitCommit,
  wikiCopyIn,
  wikiCreateFile,
  wikiDeleteFile,
  wikiEnsureDir,
  wikiEnsureGitignore,
  wikiDeleteSourceFile,
  wikiListDir,
  wikiListTree,
  wikiMove,
  wikiReadFile,
  wikiReadImage,
  wikiRemoveDir,
  wikiSeed,
  wikiWriteFile,
} from '../index.js';
import { freshClaudeMd } from '../claudeMd.js';
import { SEED_CLAUDE, SEED_CLAUDE_EN, SEED_CLAUDE_LEGACY, SEED_CLAUDE_LEGACY_EN, withoutKnowledgeRules } from '../seed.js';

const TOPIC_DOCUMENT =
  '{"format":"reading-topic","version":1,"head":"---\\nstatus: 未解答\\n---\\n\\n","doc":{"type":"doc","content":[{"type":"paragraph","attrs":{"blockId":"abc123"},"content":[{"type":"text","text":"原生正文","marks":[{"type":"bold"}]}]}]}}';

const roots: string[] = [];

function topicRoot(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wiki-topic-test-'));
  fs.mkdirSync(path.join(root, 'questions'));
  fs.mkdirSync(path.join(root, 'concepts'));
  roots.push(root);
  return root;
}

afterEach(() => {
  for (const r of roots.splice(0)) fs.rmSync(r, { recursive: true, force: true });
});

describe('原生主题文档', () => {
  it('迁移后保留 Markdown 备份，读取原生文档原样返回', async () => {
    const root = topicRoot();
    fs.writeFileSync(path.join(root, 'questions/a.md'), '旧 Markdown');
    expect(await wikiReadFile(root, 'questions/a.md')).toBe('旧 Markdown');

    await wikiWriteFile(root, 'questions/a.md', TOPIC_DOCUMENT, false);
    expect(fs.readFileSync(path.join(root, 'questions/a.md'), 'utf8')).toBe('旧 Markdown');
    expect(await wikiReadFile(root, 'questions/a.md')).toBe(TOPIC_DOCUMENT);
    const updated = TOPIC_DOCUMENT.replace('原生正文', '新正文');
    await wikiWriteFile(root, 'questions/a.md', updated, false);
    expect(await wikiReadFile(root, 'questions/a.md')).toBe(updated);
    await expect(wikiWriteFile(root, 'questions/a.md', '旧写入', false)).rejects.toThrow();
    await expect(wikiReadFile(root, 'questions/a.tiptap.json')).rejects.toThrow();
    expect(fs.readdirSync(path.join(root, 'questions')).every(n => !n.startsWith('.'))).toBe(true);
  });

  it('列树时原生文档遮蔽同名备份，时间取原生文档的', async () => {
    const root = topicRoot();
    fs.writeFileSync(path.join(root, 'questions/a.md'), '旧正文');
    fs.writeFileSync(path.join(root, 'questions/a.tiptap.json'), TOPIC_DOCUMENT);
    fs.writeFileSync(path.join(root, 'questions/b.tiptap.json'), TOPIC_DOCUMENT);
    fs.writeFileSync(path.join(root, 'questions/legacy.md'), '旧主题');
    fs.writeFileSync(path.join(root, 'concepts/ignored.tiptap.json'), TOPIC_DOCUMENT);

    const pages = (await wikiListTree(root)).filter(e => !e.isDir);
    expect(pages).toHaveLength(3);
    const a = pages.find(e => e.relPath === 'questions/a.md')!;
    expect(a.name).toBe('a.md');
    expect(a.mtimeMs).toBe(Math.floor(fs.statSync(path.join(root, 'questions/a.tiptap.json')).mtimeMs));
    expect(pages.some(e => e.relPath === 'questions/b.md')).toBe(true);
    expect(pages.some(e => e.relPath === 'questions/legacy.md')).toBe(true);
  });

  it('原生文档损坏或格式不对时绝不退回读备份', async () => {
    const root = topicRoot();
    fs.writeFileSync(path.join(root, 'questions/a.md'), '不能回退的旧正文');
    const native = path.join(root, 'questions/a.tiptap.json');
    for (const invalid of [
      '{broken',
      TOPIC_DOCUMENT.replace('reading-topic', 'other'),
      TOPIC_DOCUMENT.replace('"version":1', '"version":2'),
      TOPIC_DOCUMENT.replace('"head":', '"missing_head":'),
      TOPIC_DOCUMENT.replace('"type":"doc"', '"type":"paragraph"'),
      TOPIC_DOCUMENT.replace('"content":[{', '"not_content":[{'),
    ]) {
      fs.writeFileSync(native, invalid);
      await expect(wikiReadFile(root, 'questions/a.md')).rejects.toThrow();
      await expect(wikiWriteFile(root, 'questions/a.md', 'Markdown', false)).rejects.toThrow();
    }
    fs.rmSync(native);
    fs.mkdirSync(native);
    await expect(wikiReadFile(root, 'questions/a.md')).rejects.toThrow();
  });

  it('新建时两种格式都查重，原生文档进 git', async () => {
    const root = topicRoot();
    await wikiCreateFile(root, 'questions/a.md', TOPIC_DOCUMENT);
    expect(fs.existsSync(path.join(root, 'questions/a.md'))).toBe(false);
    expect(await wikiReadFile(root, 'questions/a.md')).toBe(TOPIC_DOCUMENT);
    await expect(wikiCreateFile(root, 'questions/a.md', 'Markdown')).rejects.toThrow();
    fs.writeFileSync(path.join(root, 'questions/legacy.md'), '旧正文');
    await expect(wikiCreateFile(root, 'questions/legacy.md', TOPIC_DOCUMENT)).rejects.toThrow();
    await expect(wikiCreateFile(root, 'concepts/a.md', TOPIC_DOCUMENT)).rejects.toThrow();
    await expect(
      wikiCreateFile(root, 'questions/b.md', TOPIC_DOCUMENT.replace('"version":1', '"version":2')),
    ).rejects.toThrow();
    expect(fs.existsSync(path.join(root, 'questions/b.tiptap.json'))).toBe(false);
    const committed = execFileSync('git', ['show', 'HEAD:questions/a.tiptap.json'], { cwd: root, encoding: 'utf8', env: gitEnv() });
    expect(committed).toBe(TOPIC_DOCUMENT);
  });

  it('删除同时删原生文档和备份，不会复活', async () => {
    const root = topicRoot();
    fs.writeFileSync(path.join(root, 'questions/a.md'), '旧正文');
    fs.writeFileSync(path.join(root, 'questions/a.tiptap.json'), TOPIC_DOCUMENT);
    await wikiDeleteFile(root, 'questions/a.md');
    expect(fs.existsSync(path.join(root, 'questions/a.md'))).toBe(false);
    expect(fs.existsSync(path.join(root, 'questions/a.tiptap.json'))).toBe(false);
    await expect(wikiReadFile(root, 'questions/a.md')).rejects.toThrow();
    await expect(wikiDeleteFile(root, 'questions/a.md')).rejects.toThrow();
    await wikiCreateFile(root, 'questions/a.md', TOPIC_DOCUMENT);
    await wikiDeleteFile(root, 'questions/a.md');
    fs.writeFileSync(path.join(root, 'concepts/a.md'), '普通正文');
    await wikiDeleteFile(root, 'concepts/a.md');
    expect(fs.existsSync(path.join(root, 'concepts/a.md'))).toBe(false);
  });

  it.skipIf(process.platform === 'win32')('原生文档是指向根外的软链时一律拒绝', async () => {
    const root = topicRoot();
    const outside = `${root}.outside`;
    roots.push(outside);
    fs.writeFileSync(outside, TOPIC_DOCUMENT);
    fs.writeFileSync(path.join(root, 'questions/a.md'), '旧正文');
    fs.symlinkSync(outside, path.join(root, 'questions/a.tiptap.json'));
    await expect(wikiReadFile(root, 'questions/a.md')).rejects.toThrow();
    await expect(wikiWriteFile(root, 'questions/a.md', TOPIC_DOCUMENT, false)).rejects.toThrow();
    await expect(wikiDeleteFile(root, 'questions/a.md')).rejects.toThrow();
    fs.rmSync(outside);
    await expect(wikiReadFile(root, 'questions/a.md')).rejects.toThrow();
  });
});

describe('路径安全', () => {
  it('拒绝上跳和绝对路径', () => {
    for (const bad of ['../x.md', 'concepts/../../x.md', '/etc/passwd.md', './x.md', '']) {
      expect(() => checkRelShape(bad)).toThrow();
    }
    expect(() => checkRelShape('concepts/a.md')).not.toThrow();
  });

  it('只放行 .md，落点在根下', async () => {
    const root = topicRoot();
    await expect(safeJoin(root, 'notes.txt', true)).rejects.toThrow();
    await expect(safeJoin(root, '../escape.md', true)).rejects.toThrow();
    const ok = await safeJoin(root, 'concepts/a.md', true);
    expect(ok.startsWith(fs.realpathSync(root))).toBe(true);
  });

  it('.md 之外只认主题共享数据 <主题>/.data/<名>.json 的读写', async () => {
    const root = topicRoot();
    await wikiEnsureDir(root, 'A/.data');
    await wikiWriteFile(root, 'A/.data/plan.json', '{"n":1}\n', false);
    expect(await wikiReadFile(root, 'A/.data/plan.json')).toBe('{"n":1}\n');
    // 长得像主题文档的数据也按原文落盘，不进原生文档分支
    await wikiWriteFile(root, 'A/.data/doc.json', TOPIC_DOCUMENT, false);
    expect(fs.readFileSync(path.join(root, 'A/.data/doc.json'), 'utf8')).toBe(TOPIC_DOCUMENT);
    for (const bad of ['A/.data/Plan.json', 'A/notes.json', 'A/.data/x/y.json', '.data/plan.json']) {
      await expect(wikiWriteFile(root, bad, '{}', false)).rejects.toThrow();
    }
  });

  it('建目录幂等，可以多级，keep 时放 .gitkeep', async () => {
    const root = topicRoot();
    await wikiEnsureDir(root, '输出');
    expect(fs.statSync(path.join(root, '输出')).isDirectory()).toBe(true);
    await wikiEnsureDir(root, '输出');
    await wikiEnsureDir(root, 'A/概念与实体', true);
    expect(fs.statSync(path.join(root, 'A/概念与实体')).isDirectory()).toBe(true);
    expect(fs.existsSync(path.join(root, 'A/概念与实体/.gitkeep'))).toBe(true);
    expect(fs.existsSync(path.join(root, 'A/.gitkeep'))).toBe(false);
    await expect(wikiEnsureDir(root, 'a/../b')).rejects.toThrow();
    await expect(wikiEnsureDir(root, '..')).rejects.toThrow();
    await expect(wikiEnsureDir(root, '')).rejects.toThrow();
  });

  it('删文件夹：默认只删空的（.gitkeep 不算），recursive 连内容一起删，不出根', async () => {
    const root = topicRoot();
    fs.writeFileSync(path.join(root, 'questions/.gitkeep'), '');
    expect(await wikiRemoveDir(root, 'questions')).toBe(true);
    expect(fs.existsSync(path.join(root, 'questions'))).toBe(false);
    fs.writeFileSync(path.join(root, 'concepts/a.md'), 'A');
    expect(await wikiRemoveDir(root, 'concepts')).toBe(false);
    expect(fs.existsSync(path.join(root, 'concepts/a.md'))).toBe(true);
    expect(await wikiRemoveDir(root, 'concepts', true)).toBe(true);
    expect(fs.existsSync(path.join(root, 'concepts'))).toBe(false);
    expect(await wikiRemoveDir(root, 'missing')).toBe(false);
    fs.writeFileSync(path.join(root, 'a.md'), 'A');
    await expect(wikiRemoveDir(root, 'a.md', true)).rejects.toThrow();
    await expect(wikiRemoveDir(root, '..', true)).rejects.toThrow();
  });
});

describe('正文图片', () => {
  it('按扩展名白名单读图并转 base64', async () => {
    const root = topicRoot();
    fs.mkdirSync(path.join(root, 'assets'));
    fs.writeFileSync(path.join(root, 'assets/a.png'), Buffer.from('\x89PNG\r\n', 'latin1'));
    const img = await wikiReadImage(root, 'assets/a.png');
    expect(img.mime).toBe('image/png');
    expect(Buffer.from(img.data, 'base64').toString('latin1')).toBe('\x89PNG\r\n');
    expect((await wikiReadImage(root, 'assets/a.PNG'.replace('PNG', 'png'))).mime).toBe('image/png');

    await expect(wikiReadImage(root, '../a.png')).rejects.toThrow();
    await expect(wikiReadImage(root, '/etc/hosts.png')).rejects.toThrow();
    await expect(wikiReadImage(root, 'assets/a.exe')).rejects.toThrow();
    fs.mkdirSync(path.join(root, 'assets/dir.png'));
    await expect(wikiReadImage(root, 'assets/dir.png')).rejects.toThrow();
    await expect(wikiReadImage(root, 'assets/missing.png')).rejects.toThrow();
  });
});

describe('播种', () => {
  it('老布局的根：按语言写老版规范文件、补老目录，已存在的不覆盖', async () => {
    const en = topicRoot();
    await wikiSeed(en, 'en');
    expect(fs.readFileSync(path.join(en, 'CLAUDE.md'), 'utf8')).toBe(SEED_CLAUDE_LEGACY_EN);
    expect(fs.existsSync(path.join(en, 'sources/.gitkeep'))).toBe(true);
    await wikiSeed(en, null);
    expect(fs.readFileSync(path.join(en, 'CLAUDE.md'), 'utf8')).toBe(SEED_CLAUDE_LEGACY_EN);

    const zh = topicRoot();
    await wikiSeed(zh, null);
    expect(fs.readFileSync(path.join(zh, 'CLAUDE.md'), 'utf8')).toBe(SEED_CLAUDE_LEGACY);
    await wikiSeed(zh, 'en');
    expect(fs.readFileSync(path.join(zh, 'CLAUDE.md'), 'utf8')).toBe(SEED_CLAUDE_LEGACY);

    const other = topicRoot();
    await wikiSeed(other, 'fr');
    expect(fs.readFileSync(path.join(other, 'CLAUDE.md'), 'utf8')).toBe(SEED_CLAUDE_LEGACY);
  });

  it('新根（没有老目录）与明说 v2 的根：只建 待整理/ 与 .gitignore，写新版规范', async () => {
    const fresh = fs.mkdtempSync(path.join(os.tmpdir(), 'wiki-seed-v2-'));
    roots.push(fresh);
    await wikiSeed(fresh, null);
    expect(fs.readFileSync(path.join(fresh, 'CLAUDE.md'), 'utf8')).toBe(freshClaudeMd('zh'));
    expect(fs.existsSync(path.join(fresh, '待整理/.gitkeep'))).toBe(true);
    expect(fs.existsSync(path.join(fresh, '.gitignore'))).toBe(true);
    for (const dir of ['questions', 'sources', 'excerpts', 'concepts', 'entities']) {
      expect(fs.existsSync(path.join(fresh, dir))).toBe(false);
    }

    // 迁移后的根：老目录还剩一个没删（里面有用户自己的东西），明说 v2 也不会再长出别的老目录
    const migrated = topicRoot();
    await wikiSeed(migrated, 'en', 'v2');
    expect(fs.readFileSync(path.join(migrated, 'CLAUDE.md'), 'utf8')).toBe(freshClaudeMd('en'));
    expect(fs.existsSync(path.join(migrated, 'sources'))).toBe(false);
  });

  it('英文规范保留机器取值原样', () => {
    for (const v of ['未解答', '部分回答', '已回答', 'reading-topic', '译：', 'book_id', 'topic:', 'browse_topics']) {
      expect(SEED_CLAUDE_LEGACY_EN).toContain(v);
    }
    for (const dir of ['questions', 'sources', 'excerpts', 'concepts', 'entities']) {
      expect(SEED_CLAUDE_LEGACY_EN).toContain(`\`${dir}/\``);
    }
    for (const v of ['未解答', '部分回答', '已回答', 'reading-topic', '译：', 'book_id', 'browse_topics', '主题.tiptap.json', '待整理/', 'type: source', 'type: excerpt']) {
      expect(SEED_CLAUDE_EN).toContain(v);
      expect(SEED_CLAUDE).toContain(v);
    }
    // 概念页 / 实体页已取消：新版规范不再教 agent 写它们
    for (const v of ['type: concept', 'type: entity']) {
      expect(SEED_CLAUDE_EN).not.toContain(v);
      expect(SEED_CLAUDE).not.toContain(v);
    }
  });

  it('withoutKnowledgeRules：老规范里讲概念 / 实体的句子换掉，没有就返回 null', () => {
    for (const seed of [SEED_CLAUDE, SEED_CLAUDE_EN]) expect(withoutKnowledgeRules(seed)).toBeNull();
    const zh = '# 规范\n\n- 概念页与实体页：放在主题文件夹里的任意位置（根目录或子文件夹都行），页头必须写 `type: concept` 或 `type: entity`，不写会被当成总结。\n\n## 记住的事\n- 用户自己的规矩\n';
    const next = withoutKnowledgeRules(zh);
    expect(next).not.toContain('type: concept');
    expect(next).toContain('页面只有总结一种');
    expect(next).toContain('- 用户自己的规矩');
    const en = 'Concepts and entities can sit anywhere inside the topic folder; the header must have `type: concept` or `type: entity`, otherwise the page counts as a summary.';
    expect(withoutKnowledgeRules(en)).toContain('no concept or entity pages');
  });
});

describe('主题即文件夹：主题原生文件', () => {
  it('文件夹里的「主题.md」读写落在同目录的 主题.tiptap.json，列树报成 主题.md', async () => {
    const root = topicRoot();
    fs.mkdirSync(path.join(root, 'AI 记忆'));
    await wikiCreateFile(root, 'AI 记忆/主题.md', TOPIC_DOCUMENT);
    expect(fs.existsSync(path.join(root, 'AI 记忆/主题.tiptap.json'))).toBe(true);
    expect(fs.existsSync(path.join(root, 'AI 记忆/主题.md'))).toBe(false);
    expect(await wikiReadFile(root, 'AI 记忆/主题.md')).toBe(TOPIC_DOCUMENT);
    const pages = (await wikiListTree(root)).filter(e => !e.isDir).map(e => e.relPath);
    expect(pages).toEqual(['AI 记忆/主题.md']);
  });

  it('老目录与根目录里叫「主题.md」的只是普通页面', async () => {
    const root = topicRoot();
    await expect(wikiCreateFile(root, 'concepts/主题.md', TOPIC_DOCUMENT)).rejects.toThrow();
    await wikiCreateFile(root, 'concepts/主题.md', '普通概念');
    expect(fs.readFileSync(path.join(root, 'concepts/主题.md'), 'utf8')).toBe('普通概念');
    fs.writeFileSync(path.join(root, 'concepts/主题.tiptap.json'), TOPIC_DOCUMENT);
    const pages = (await wikiListTree(root)).filter(e => !e.isDir).map(e => e.relPath);
    expect(pages).toEqual(['concepts/主题.md']);
  });
});

describe('wiki_move', () => {
  it('挪文件：目标父目录不存在就建，不提交 git', async () => {
    const root = topicRoot();
    fs.writeFileSync(path.join(root, 'concepts/a.md'), 'A');
    await wikiMove(root, 'concepts/a.md', '主题甲/概念与实体/a.md');
    expect(fs.readFileSync(path.join(root, '主题甲/概念与实体/a.md'), 'utf8')).toBe('A');
    expect(fs.existsSync(path.join(root, 'concepts/a.md'))).toBe(false);
    expect(fs.existsSync(path.join(root, '.git'))).toBe(false);
  });

  it('挪文件夹整个搬走，里面的原文与页面都跟着', async () => {
    const root = topicRoot();
    fs.mkdirSync(path.join(root, '甲/论文'), { recursive: true });
    fs.writeFileSync(path.join(root, '甲/主题.tiptap.json'), TOPIC_DOCUMENT);
    fs.writeFileSync(path.join(root, '甲/论文/x.pdf'), 'pdf');
    await wikiMove(root, '甲', '乙');
    expect(fs.existsSync(path.join(root, '乙/主题.tiptap.json'))).toBe(true);
    expect(fs.readFileSync(path.join(root, '乙/论文/x.pdf'), 'utf8')).toBe('pdf');
    expect(fs.existsSync(path.join(root, '甲'))).toBe(false);
  });

  it('挪主题逻辑页实际挪原生 JSON，备份一起走', async () => {
    const root = topicRoot();
    fs.writeFileSync(path.join(root, 'questions/题.tiptap.json'), TOPIC_DOCUMENT);
    fs.writeFileSync(path.join(root, 'questions/题.md'), '旧备份');
    await wikiMove(root, 'questions/题.md', '题/主题.md');
    expect(fs.readFileSync(path.join(root, '题/主题.tiptap.json'), 'utf8')).toBe(TOPIC_DOCUMENT);
    expect(fs.readFileSync(path.join(root, '题/主题.md'), 'utf8')).toBe('旧备份');
    expect(fs.readdirSync(path.join(root, 'questions'))).toEqual([]);
    expect(await wikiReadFile(root, '题/主题.md')).toBe(TOPIC_DOCUMENT);
    await expect(wikiMove(root, '题/主题.md', 'concepts/题.md')).rejects.toThrow();
  });

  it('目标已存在报错、不覆盖；源不存在报错', async () => {
    const root = topicRoot();
    fs.writeFileSync(path.join(root, 'concepts/a.md'), 'A');
    fs.writeFileSync(path.join(root, 'concepts/b.md'), 'B');
    await expect(wikiMove(root, 'concepts/a.md', 'concepts/b.md')).rejects.toThrow();
    expect(fs.readFileSync(path.join(root, 'concepts/b.md'), 'utf8')).toBe('B');
    expect(fs.readFileSync(path.join(root, 'concepts/a.md'), 'utf8')).toBe('A');
    await expect(wikiMove(root, 'concepts/none.md', 'concepts/c.md')).rejects.toThrow();
  });

  it('越界一律拒绝：上跳、绝对路径、挪进自己里面', async () => {
    const root = topicRoot();
    fs.writeFileSync(path.join(root, 'concepts/a.md'), 'A');
    await expect(wikiMove(root, 'concepts/a.md', '../a.md')).rejects.toThrow();
    await expect(wikiMove(root, 'concepts/a.md', '/tmp/a.md')).rejects.toThrow();
    await expect(wikiMove(root, '../x', 'concepts/x')).rejects.toThrow();
    await expect(wikiMove(root, 'concepts', 'concepts/sub')).rejects.toThrow();
    expect(fs.readFileSync(path.join(root, 'concepts/a.md'), 'utf8')).toBe('A');
  });

  it.skipIf(process.platform === 'win32')('目标父目录是指向根外的软链时拒绝', async () => {
    const root = topicRoot();
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'wiki-outside-'));
    roots.push(outside);
    fs.symlinkSync(outside, path.join(root, 'link'));
    fs.writeFileSync(path.join(root, 'concepts/a.md'), 'A');
    await expect(wikiMove(root, 'concepts/a.md', 'link/a.md')).rejects.toThrow();
    await expect(wikiMove(root, 'concepts/a.md', 'link/deeper/a.md')).rejects.toThrow();
    expect(fs.readdirSync(outside)).toEqual([]);
  });
});

describe('wiki_ensure_gitignore', () => {
  it('没有就新建，大小写都排；再调一次不重复', async () => {
    const root = topicRoot();
    expect(await wikiEnsureGitignore(root)).toBe(true);
    const text = fs.readFileSync(path.join(root, '.gitignore'), 'utf8');
    expect(text).toContain('*.[Pp][Dd][Ff]');
    expect(text).toContain('*.[Mm][Pp]4');
    // 四段由 app 维护：忽略二进制、assets/ 插图反向放行、文字版目录、原子写的临时文件，各一行注释
    expect(text.split('\n').filter(line => line.startsWith('#'))).toHaveLength(4);
    expect(text.split('\n')).toContain('.reading/texts/');
    expect(text.split('\n')).toContain('.*.tmp');
    expect(await wikiEnsureGitignore(root)).toBe(false);
    expect(fs.readFileSync(path.join(root, '.gitignore'), 'utf8')).toBe(text);
  });

  it('用户已有的内容原样保留，只追加缺的', async () => {
    const root = topicRoot();
    fs.writeFileSync(path.join(root, '.gitignore'), `node_modules\n${GITIGNORE_PATTERNS[0]}`);
    await wikiEnsureGitignore(root);
    const text = fs.readFileSync(path.join(root, '.gitignore'), 'utf8');
    expect(text.startsWith(`node_modules\n${GITIGNORE_PATTERNS[0]}\n`)).toBe(true);
    expect(text.split('\n').filter(line => line === GITIGNORE_PATTERNS[0])).toHaveLength(1);
    for (const pattern of GITIGNORE_PATTERNS) expect(text.split('\n')).toContain(pattern);
  });

  it('提交前自动补上，PDF 不进历史（扩展名大写也排掉）', async () => {
    const root = topicRoot();
    fs.writeFileSync(path.join(root, 'concepts/a.md'), 'A');
    fs.writeFileSync(path.join(root, 'concepts/b.PDF'), 'pdf');
    await gitCommit(root, 'test');
    const files = execFileSync('git', ['ls-files'], { cwd: root, encoding: 'utf8', env: gitEnv() }).split('\n');
    expect(files).toContain('concepts/a.md');
    expect(files).toContain('.gitignore');
    expect(files).not.toContain('concepts/b.PDF');
  });
});

describe('wiki_ensure_gitignore：图片只在主题文件夹与待整理里忽略', () => {
  const checkIgnore = (root: string, rel: string): boolean => {
    try {
      execFileSync('git', ['check-ignore', '-q', rel], { cwd: root, env: gitEnv() });
      return true;
    } catch {
      return false;
    }
  };

  it('assets/ 下的插图进 git，主题文件夹与 待整理/ 里的图片、PDF 不进', async () => {
    const root = topicRoot();
    execFileSync('git', ['init', '-q'], { cwd: root, env: gitEnv() });
    await wikiEnsureGitignore(root);
    expect(checkIgnore(root, 'assets/a.png')).toBe(false);
    expect(checkIgnore(root, 'assets/sub/b.JPG')).toBe(false);
    expect(checkIgnore(root, 'assets/c.webp')).toBe(false);
    expect(checkIgnore(root, 'AI 记忆/照片/a.png')).toBe(true);
    expect(checkIgnore(root, 'AI 记忆/照片/b.HEIC')).toBe(true);
    expect(checkIgnore(root, '待整理/a.jpeg')).toBe(true);
    expect(checkIgnore(root, 'AI 记忆/论文/a.pdf')).toBe(true);
    expect(checkIgnore(root, '.reading/texts/b1.md')).toBe(true);
    expect(checkIgnore(root, '.reading/components/c1.md')).toBe(false);
    expect(checkIgnore(root, 'assets/a.pdf')).toBe(true);
    expect(checkIgnore(root, 'AI 记忆/总结.md')).toBe(false);
  });

  it('只写过老版规则的 .gitignore 幂等升级：补上反向规则、排在忽略规则之后，不重复', async () => {
    const root = topicRoot();
    execFileSync('git', ['init', '-q'], { cwd: root, env: gitEnv() });
    const legacy = `node_modules\n\n# 以下由深读 app 维护：原文二进制（PDF、EPUB、音视频、图片）不进 git。扩展名写成 [Pp][Dd][Ff] 形式，大小写都排除（不依赖 core.ignorecase）\n${GITIGNORE_PATTERNS.join('\n')}\n`;
    fs.writeFileSync(path.join(root, '.gitignore'), legacy);
    expect(checkIgnore(root, 'assets/a.png')).toBe(true);
    expect(await wikiEnsureGitignore(root)).toBe(true);
    const text = fs.readFileSync(path.join(root, '.gitignore'), 'utf8');
    expect(text.startsWith(legacy)).toBe(true);
    for (const pattern of GITIGNORE_ASSET_PATTERNS) {
      expect(text.split('\n').filter(line => line === pattern)).toHaveLength(1);
    }
    expect(checkIgnore(root, 'assets/a.png')).toBe(false);
    expect(await wikiEnsureGitignore(root)).toBe(false);
    expect(fs.readFileSync(path.join(root, '.gitignore'), 'utf8')).toBe(text);
  });

  it('提交时 assets/ 插图进历史、主题文件夹里的照片不进', async () => {
    const root = topicRoot();
    fs.mkdirSync(path.join(root, 'assets'));
    fs.mkdirSync(path.join(root, 'A'));
    fs.writeFileSync(path.join(root, 'assets/a.png'), 'png');
    fs.writeFileSync(path.join(root, 'A/b.png'), 'png');
    await gitCommit(root, 'test');
    const files = execFileSync('git', ['ls-files'], { cwd: root, encoding: 'utf8', env: gitEnv() }).split('\n');
    expect(files).toContain('assets/a.png');
    expect(files).not.toContain('A/b.png');
  });
});

describe('wiki_copy_in', () => {
  it('复制进来不动原件，同名加「 2」，返回 sha1', async () => {
    const root = topicRoot();
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'wiki-src-'));
    roots.push(outside);
    const src = path.join(outside, '论文.pdf');
    fs.writeFileSync(src, 'hello');
    const first = await wikiCopyIn(root, src, '甲/论文/论文.pdf');
    expect(first).toEqual({ rel: '甲/论文/论文.pdf', sha1: 'aaf4c61ddcc5e8a2dabede0f3b482cd9aea9434d' });
    const second = await wikiCopyIn(root, src, '甲/论文/论文.pdf');
    expect(second.rel).toBe('甲/论文/论文 2.pdf');
    expect((await wikiCopyIn(root, src, '甲/论文/论文.pdf')).rel).toBe('甲/论文/论文 3.pdf');
    expect(fs.readFileSync(src, 'utf8')).toBe('hello');
    expect(fs.readFileSync(path.join(root, '甲/论文/论文 2.pdf'), 'utf8')).toBe('hello');
  });

  it('源必须是绝对路径的文件，目标不能越界', async () => {
    const root = topicRoot();
    await expect(wikiCopyIn(root, 'relative.pdf', 'a.pdf')).rejects.toThrow();
    await expect(wikiCopyIn(root, root, 'a.pdf')).rejects.toThrow();
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'wiki-src-'));
    roots.push(outside);
    fs.writeFileSync(path.join(outside, 'x.pdf'), 'x');
    await expect(wikiCopyIn(root, path.join(outside, 'x.pdf'), '../x.pdf')).rejects.toThrow();
  });
});

describe('wikiDeleteSourceFile', () => {
  it('能删 PDF 这类非 .md 文件，路径越界照样拦', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wiki-del-'));
    fs.writeFileSync(path.join(dir, 'a.pdf'), 'x');
    await wikiDeleteSourceFile(dir, 'a.pdf');
    expect(fs.existsSync(path.join(dir, 'a.pdf'))).toBe(false);
    await expect(wikiDeleteSourceFile(dir, '../b.pdf')).rejects.toThrow();
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe('wikiListDir', () => {
  function dirRoot(): string {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wiki-listdir-test-'));
    roots.push(root);
    fs.mkdirSync(path.join(root, '大模型评测', '论文'), { recursive: true });
    fs.mkdirSync(path.join(root, '大模型评测', '.git'));
    fs.writeFileSync(path.join(root, '大模型评测', '主题.tiptap.json'), TOPIC_DOCUMENT);
    fs.writeFileSync(path.join(root, '大模型评测', '主题.md'), '迁移备份');
    fs.writeFileSync(path.join(root, '大模型评测', '笔记.md'), '# 笔记');
    fs.writeFileSync(path.join(root, '大模型评测', '报告.docx'), 'x'.repeat(2048));
    fs.writeFileSync(path.join(root, '大模型评测', '~$报告.docx'), 'lock');
    fs.writeFileSync(path.join(root, '大模型评测', '.DS_Store'), '');
    fs.writeFileSync(path.join(root, '大模型评测', '论文', 'Attention.pdf'), 'pdf');
    fs.writeFileSync(path.join(root, '大模型评测', '论文', '.hidden'), '');
    return root;
  }

  it('列出目录下所有文件与文件夹（不只 .md），带大小与修改时间；隐藏项、.git、.DS_Store、~$ 锁文件跳过', async () => {
    const root = dirRoot();
    const entries = await wikiListDir(root, '大模型评测');
    const byRel = new Map(entries.map(entry => [entry.rel, entry]));
    expect([...byRel.keys()].sort()).toEqual(['大模型评测/主题.md', '大模型评测/报告.docx', '大模型评测/笔记.md', '大模型评测/论文'].sort());
    expect(byRel.get('大模型评测/报告.docx')).toMatchObject({ isDir: false, size: 2048 });
    expect(byRel.get('大模型评测/报告.docx')?.mtimeMs).toBeGreaterThan(0);
    // 文件夹的 size 是里面有几项（隐藏项不算）
    expect(byRel.get('大模型评测/论文')).toMatchObject({ isDir: true, size: 1 });
  });

  it('主题的原生文件报成 主题.md，旁边的迁移备份遮掉', async () => {
    const root = dirRoot();
    const topic = (await wikiListDir(root, '大模型评测')).filter(entry => entry.rel.startsWith('大模型评测/主题'));
    expect(topic).toEqual([expect.objectContaining({ rel: '大模型评测/主题.md', size: Buffer.byteLength(TOPIC_DOCUMENT) })]);
  });

  it('recursive 时子文件夹里的也平铺列出；空串 = wiki 根', async () => {
    const root = dirRoot();
    const deep = (await wikiListDir(root, '大模型评测', { recursive: true })).map(entry => entry.rel);
    expect(deep).toContain('大模型评测/论文/Attention.pdf');
    expect(deep).not.toContain('大模型评测/论文/.hidden');
    const top = (await wikiListDir(root, '')).map(entry => entry.rel);
    expect(top).toEqual(['大模型评测']);
  });

  it('目录不存在、是文件、越出 wiki 根都抛错', async () => {
    const root = dirRoot();
    await expect(wikiListDir(root, '没有这个')).rejects.toThrow();
    await expect(wikiListDir(root, '大模型评测/笔记.md')).rejects.toThrow(/不是文件夹|Not a folder/);
    await expect(wikiListDir(root, '../')).rejects.toThrow();
    await expect(wikiListDir(root, '大模型评测/../../etc')).rejects.toThrow();
  });
});
