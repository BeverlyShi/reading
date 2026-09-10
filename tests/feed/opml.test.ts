/**
 * 收件箱 · OPML 导入导出
 *
 * 覆盖：分组树拍平（本产品左栏没有分组）、缺 text 时用地址顶着、导出再导入往返一致。
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect } from 'vitest';
import { importOpml, exportOpml } from '../../src/services/feed/opml';

const OPML = readFileSync(resolve(process.cwd(), 'tests/fixtures/feed/opml.xml'), 'utf-8');

describe('importOpml', () => {
  it('把分组树拍平，只留带 xmlUrl 的节点', () => {
    expect(importOpml(OPML)).toEqual([
      { title: '灯下漫笔', url: 'https://dengxia.example.com/feed.xml', siteUrl: 'https://dengxia.example.com' },
      { title: '山雨工作室', url: 'https://shanyu.example.org/atom.xml', siteUrl: 'https://shanyu.example.org' },
      { title: '近观', url: 'https://jinguan.example.net/feed.json' },
    ]);
  });

  it('没有 text 的节点先用地址顶着（首次拉取后会被 feed 自报标题覆盖）', () => {
    const feeds = importOpml(
      `<opml version="2.0"><body><outline xmlUrl="https://a.example.com/feed"/></body></opml>`,
    );
    expect(feeds).toEqual([{ title: 'https://a.example.com/feed', url: 'https://a.example.com/feed' }]);
  });

  it('rsshub:// 路由原样保留（拉取时才映射到实例）', () => {
    const feeds = importOpml(
      `<opml version="2.0"><body><outline text="某人" xmlUrl="rsshub://twitter/user/x"/></body></opml>`,
    );
    expect(feeds).toEqual([{ title: '某人', url: 'rsshub://twitter/user/x' }]);
  });
});

describe('exportOpml', () => {
  it('导出再导入，一条不多一条不少', () => {
    const feeds = importOpml(OPML);
    const xml = exportOpml(feeds.map(f => ({ title: f.title, url: f.url, siteUrl: f.siteUrl ?? null })));
    expect(xml).toContain('<opml');
    expect(importOpml(xml)).toEqual(feeds);
  });

  it('空清单也能导出成合法 OPML', () => {
    expect(importOpml(exportOpml([]))).toEqual([]);
  });
});
