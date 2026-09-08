import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import vm from 'node:vm';
import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';

const contentScript = readFileSync(resolve(process.cwd(), 'extension/content.js'), 'utf8');

function runContentScript(html: string, url: string) {
  const dom = new JSDOM(html, { url });
  return vm.runInNewContext(contentScript, {
    document: dom.window.document,
    location: dom.window.location,
    URL: dom.window.URL,
    Date,
    console,
    Readability: class {
      parse() { return { content: '<p>普通文章</p>' }; }
    },
  }) as { ok: boolean; payload?: { title: string; html: string; siteName?: string } };
}

describe('Chrome content script YouTube extraction', () => {
  it.each([
    'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    'https://youtube.com/shorts/dQw4w9WgXcQ',
    'https://youtu.be/dQw4w9WgXcQ?t=42',
  ])('recognizes %s without requiring Readability content', url => {
    const result = runContentScript(
      '<head><meta property="og:title" content="示例视频 - YouTube"><meta property="og:description" content="描述 &lt;保留&gt;"></head>',
      url,
    );
    expect(result.ok).toBe(true);
    expect(result.payload).toMatchObject({
      title: '示例视频',
      html: '<p>描述 &lt;保留&gt;</p>',
      siteName: 'YouTube',
    });
  });

  it('keeps a valid YouTube import when description is absent', () => {
    const result = runContentScript('<head><meta property="og:title" content="无描述视频"></head>', 'https://youtu.be/dQw4w9WgXcQ');
    expect(result).toMatchObject({ ok: true, payload: { title: '无描述视频', html: '' } });
  });

  it('keeps the ordinary Readability path for other pages', () => {
    expect(runContentScript('<title>普通页</title>', 'https://example.com/article')).toMatchObject({
      ok: true,
      payload: { html: '<p>普通文章</p>' },
    });
  });
});
