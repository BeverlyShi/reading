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
  wikiCreateFile,
  wikiDeleteFile,
  wikiEnsureDir,
  wikiListTree,
  wikiReadFile,
  wikiReadImage,
  wikiSeed,
  wikiWriteFile,
} from '../index.js';
import { SEED_CLAUDE, SEED_CLAUDE_EN } from '../seed.js';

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

  it('建目录幂等，只收一级', async () => {
    const root = topicRoot();
    await wikiEnsureDir(root, '输出');
    expect(fs.statSync(path.join(root, '输出')).isDirectory()).toBe(true);
    await wikiEnsureDir(root, '输出');
    await expect(wikiEnsureDir(root, 'a/b')).rejects.toThrow();
    await expect(wikiEnsureDir(root, '..')).rejects.toThrow();
    await expect(wikiEnsureDir(root, '')).rejects.toThrow();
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
  it('按语言写规范文件，已存在的不覆盖', async () => {
    const en = topicRoot();
    await wikiSeed(en, 'en');
    expect(fs.readFileSync(path.join(en, 'CLAUDE.md'), 'utf8')).toBe(SEED_CLAUDE_EN);
    expect(fs.existsSync(path.join(en, 'sources/.gitkeep'))).toBe(true);
    await wikiSeed(en, null);
    expect(fs.readFileSync(path.join(en, 'CLAUDE.md'), 'utf8')).toBe(SEED_CLAUDE_EN);

    const zh = topicRoot();
    await wikiSeed(zh, null);
    expect(fs.readFileSync(path.join(zh, 'CLAUDE.md'), 'utf8')).toBe(SEED_CLAUDE);
    await wikiSeed(zh, 'en');
    expect(fs.readFileSync(path.join(zh, 'CLAUDE.md'), 'utf8')).toBe(SEED_CLAUDE);

    const other = topicRoot();
    await wikiSeed(other, 'fr');
    expect(fs.readFileSync(path.join(other, 'CLAUDE.md'), 'utf8')).toBe(SEED_CLAUDE);
  });

  it('英文规范保留机器取值原样', () => {
    for (const v of ['未解答', '部分回答', '已回答', 'reading-topic', '译：', 'book_id', 'topic:', 'browse_topics']) {
      expect(SEED_CLAUDE_EN).toContain(v);
    }
    for (const dir of ['questions', 'sources', 'excerpts', 'concepts', 'entities']) {
      expect(SEED_CLAUDE_EN).toContain(`\`${dir}/\``);
    }
  });
});
