/**
 * 写代码的三件：沙箱规则、命令环境、读网页、提示词里的工作区一节。
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { systemPrompt } from '../prompt.js';
import { ancestorsWithin, sandboxAvailable, sandboxProfile, shellQuote, wrapInSandbox, writeSandboxProfile } from '../sandbox.js';
import { commandEnv } from '../tools/codeTools.js';
import { extractPage, fetchUrl, htmlToText, isPrivateHost } from '../tools/fetchUrl.js';

const base = realpathSync(mkdtempSync(join(tmpdir(), 'wenji-code-')));
const workspace = join(base, 'data/agent/workspace');
const attachments = join(base, 'data/agent/attachments');
mkdirSync(workspace, { recursive: true });
mkdirSync(attachments, { recursive: true });

afterAll(() => rmSync(base, { recursive: true, force: true }));

describe('沙箱规则', () => {
  const wikiRoot = join(base, 'wiki');
  mkdirSync(wikiRoot, { recursive: true });
  const profile = sandboxProfile({ workspace, wikiRoot, appDataDir: join(base, 'data'), attachments });

  it('wiki 根目录可写', () => {
    expect(profile).toContain(`(allow file-write*\n  (subpath "${workspace}")\n  (subpath "${wikiRoot}")`);
  });

  it('只放行工作区和临时目录可写；密钥、浏览器数据、app 数据目录不能读', () => {
    expect(profile).toContain('(deny file-write*)');
    expect(profile).toContain(`(subpath "${workspace}")`);
    expect(profile).toContain(`(subpath "${join(homedir(), '.ssh')}")`);
    expect(profile).toContain(`(subpath "${join(homedir(), 'Library/Keychains')}")`);
    expect(profile).toContain(`(deny file-read* (subpath "${join(base, 'data')}"))`);
    // 后写的优先：工作区、附件目录的放行要排在 app 数据目录的拦截后面
    expect(profile.indexOf('(allow file-read*')).toBeGreaterThan(profile.indexOf(`(deny file-read* (subpath "${join(base, 'data')}"))`));
    expect(profile).toContain('(literal "/usr/bin/security")');
  });

  it('工作区上面的各层目录：从数据目录到工作区的上一层', () => {
    expect(ancestorsWithin('/d', '/d/agent/workspace')).toEqual(['/d', '/d/agent']);
    expect(ancestorsWithin('/d', '/elsewhere/ws')).toEqual([]);
    expect(profile).toContain(`(allow file-read-metadata (literal "${join(base, 'data')}") (literal "${join(base, 'data/agent')}"))`);
  });

  it('命令包装：单引号转义不走样', () => {
    expect(shellQuote(`it's`)).toBe(`'it'\\''s'`);
    expect(wrapInSandbox('echo hi', '/p/s.sb')).toBe(`exec /usr/bin/sandbox-exec -f '/p/s.sb' /bin/bash -c 'echo hi'`);
  });

  it.skipIf(!sandboxAvailable())('macOS 上真跑：工作区和 wiki 能写、外面不能写、app 数据目录读不到', () => {
    const file = writeSandboxProfile(join(base, 'data/agent'), { workspace, wikiRoot, appDataDir: join(base, 'data'), attachments });
    const run = (cmd: string) => {
      try {
        return execFileSync('/bin/bash', ['-c', wrapInSandbox(cmd, file)], { cwd: workspace, stdio: 'pipe' }).toString().trim();
      } catch {
        return 'DENIED';
      }
    };
    expect(run('echo ok > a.txt && cat a.txt')).toBe('ok');
    expect(run(`echo w > ${shellQuote(join(wikiRoot, 'w.md'))} && echo done`)).toBe('done');
    // 临时目录本来就能写，所以拿家目录试
    const outside = join(homedir(), `.wenji-sandbox-test-${process.pid}`);
    try {
      expect(run(`echo x > ${shellQuote(outside)}`)).toBe('DENIED');
      expect(existsSync(outside)).toBe(false);
    } finally {
      rmSync(outside, { force: true });
    }
    expect(run(`ls ${shellQuote(join(base, 'data'))}`)).toBe('DENIED');
    expect(run(`ls ${shellQuote(attachments)} && echo ok`)).toBe('ok');
    // 工作区上面几层只放开「存在不存在」：mkdir -p 整条路径能过，但列不出 app 数据目录里有什么
    expect(run(`mkdir -p ${shellQuote(join(workspace, 'job/sub'))} && cd .. && pwd`)).toBe(join(base, 'data/agent'));
    expect(run(`ls ${shellQuote(join(base, 'data/agent'))}`)).toBe('DENIED');
  });

  it('命令环境：缓存指进工作区，PATH 补 Homebrew', () => {
    const env = commandEnv({ PATH: '/usr/bin:/bin' }, workspace);
    expect(env.npm_config_cache).toBe(join(workspace, '.cache/npm'));
    expect(env.XDG_CACHE_HOME).toBe(join(workspace, '.cache'));
    expect(env.PATH?.split(':')).toEqual(['/usr/bin', '/bin', '/opt/homebrew/bin', '/usr/local/bin']);
  });
});

describe('fetch_url', () => {
  it('本机、内网地址不访问', async () => {
    for (const h of ['localhost', '127.0.0.1', '10.1.2.3', '192.168.1.1', '172.20.0.1', '169.254.1.1', '[::1]', 'app.local']) {
      expect(isPrivateHost(h)).toBe(true);
    }
    for (const h of ['sv101.fireside.fm', '8.8.8.8', '172.32.0.1', 'fdroid.org']) expect(isPrivateHost(h)).toBe(false);
    await expect(fetchUrl('http://127.0.0.1:1420/')).rejects.toThrow(/本机和内网/);
    await expect(fetchUrl('file:///etc/hosts')).rejects.toThrow(/http/);
  });

  const html = `<!doctype html><html><head><title>第 265 期 &amp; 嘉宾</title>
    <meta property="og:description" content="节目简介">
    <link rel="alternate" type="application/rss+xml" href="/rss">
    <script>window.__DATA__={"audio":"https:\\/\\/cdn.example.com\\/ep\\/265.mp3?x=1"}</script>
    <style>.a{}</style></head>
    <body><nav>首页</nav><p>第一段<br>第二行</p><audio src="/media/a.m4a"></audio>
    <a href="/ep/264">上一期</a><a href="https://files.example.com/slides.pdf">讲义</a><a href="javascript:void 0">x</a></body></html>`;

  it('网页：标题、简介、音视频直链（含 script 里转义的）、订阅源、链接、正文', () => {
    const page = extractPage(html, 'https://sv101.fireside.fm/265');
    expect(page.title).toBe('第 265 期 & 嘉宾');
    expect(page.description).toBe('节目简介');
    expect(page.media).toEqual(expect.arrayContaining([
      'https://cdn.example.com/ep/265.mp3?x=1',
      'https://sv101.fireside.fm/media/a.m4a',
      'https://files.example.com/slides.pdf',
    ]));
    expect(page.feeds).toEqual(['https://sv101.fireside.fm/rss']);
    expect(page.links.map(l => l.url)).toEqual(['https://sv101.fireside.fm/ep/264', 'https://files.example.com/slides.pdf']);
    expect(page.text).toContain('第一段\n第二行');
    expect(page.text).not.toContain('__DATA__');
  });

  it('htmlToText 解实体、去脚本', () => {
    expect(htmlToText('<p>a&nbsp;&lt;b&gt; &#x4e2d;</p><script>x()</script>')).toBe('a <b> 中');
  });

  it('走假的 fetch：网页按字数截断，文件只回类型不下载，RSS 回附件地址', async () => {
    const fake = async (url: string) => {
      if (url.endsWith('.mp3')) return new Response('binary', { headers: { 'content-type': 'audio/mpeg', 'content-length': '123' } });
      if (url.endsWith('/rss')) {
        return new Response('<?xml version="1.0"?><rss><item><enclosure url="https://cdn.example.com/1.mp3" type="audio/mpeg"/></item></rss>', { headers: { 'content-type': 'application/rss+xml' } });
      }
      return new Response(html.replace('第一段', '长'.repeat(3000)), { headers: { 'content-type': 'text/html; charset=utf-8' } });
    };
    const page = await fetchUrl('https://sv101.fireside.fm/265', 1000, fake);
    expect((page.text as string).length).toBe(1000);
    expect(page.truncated).toBe(true);
    const file = await fetchUrl('https://cdn.example.com/ep/265.mp3', 1000, fake);
    expect(file.content_length).toBe(123);
    expect(file.note).toMatch(/没有下载/);
    const feed = await fetchUrl('https://sv101.fireside.fm/rss', 1000, fake);
    expect(feed.media).toEqual(['https://cdn.example.com/1.mp3']);
  });
});

describe('提示词里的执行命令一节', () => {
  it('打开才有，带工作区路径；没套沙箱不提沙箱；不再让 wiki 只走 edit_page', () => {
    const now = new Date(2026, 9, 27);
    expect(systemPrompt('zh', now)).not.toContain('## 执行命令');
    const on = systemPrompt('zh', now, { workspace: '/ws', sandboxed: true });
    expect(on).toContain('## 执行命令');
    expect(on).toContain('wiki 根目录');
    expect(on).toContain('import_file');
    expect(on).not.toContain('edit_page');
    expect(on).toContain('工作区：/ws');
    expect(on).toContain('沙箱');
    expect(systemPrompt('zh', now, { workspace: '/ws', sandboxed: false })).not.toContain('沙箱');
    expect(systemPrompt('en', now, { workspace: '/ws', sandboxed: true })).toContain('## Running commands');
  });
});
