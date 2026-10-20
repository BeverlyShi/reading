// @vitest-environment node
/**
 * 收件箱 · OPML 导入导出
 *
 * 覆盖：分组 outline ↔ 订阅文件夹（只有一层，嵌套取最外层）、缺 text 时用地址顶着、导出再导入往返一致。
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect } from 'vitest';
import { importOpml, exportOpml } from '../../src/services/feed/opml';

const OPML = readFileSync(resolve(process.cwd(), 'tests/fixtures/feed/opml.xml'), 'utf-8');

describe('importOpml', () => {
  it('只留带 xmlUrl 的节点；分组里的源带上分组名，顶层的源没有', () => {
    expect(importOpml(OPML)).toEqual([
      { title: '灯下漫笔', url: 'https://dengxia.example.com/feed.xml', siteUrl: 'https://dengxia.example.com' },
      { title: '山雨工作室', url: 'https://shanyu.example.org/atom.xml', siteUrl: 'https://shanyu.example.org', folder: '技术' },
      { title: '近观', url: 'https://jinguan.example.net/feed.json', folder: '技术' },
    ]);
  });

  it('分组嵌套两层：文件夹只有一层，取最外层的分组名', () => {
    const feeds = importOpml(
      `<opml version="2.0"><body>
        <outline text="技术">
          <outline text="前端">
            <outline text="甲" xmlUrl="https://a.example.com/feed"/>
          </outline>
          <outline text="乙" xmlUrl="https://b.example.com/feed"/>
        </outline>
      </body></opml>`,
    );
    expect(feeds).toEqual([
      { title: '甲', url: 'https://a.example.com/feed', folder: '技术' },
      { title: '乙', url: 'https://b.example.com/feed', folder: '技术' },
    ]);
  });

  it('分组只有 title 没有 text 也认；没名字的分组不成文件夹', () => {
    const feeds = importOpml(
      `<opml version="2.0"><body>
        <outline title="设计"><outline text="甲" xmlUrl="https://a.example.com/feed"/></outline>
        <outline text=""><outline text="乙" xmlUrl="https://b.example.com/feed"/></outline>
      </body></opml>`,
    );
    expect(feeds).toEqual([
      { title: '甲', url: 'https://a.example.com/feed', folder: '设计' },
      { title: '乙', url: 'https://b.example.com/feed' },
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
  it('没有文件夹时平铺：导出再导入，一条不多一条不少', () => {
    const feeds = importOpml(OPML).map(({ folder: _folder, ...rest }) => rest);
    const xml = exportOpml(feeds.map(f => ({ title: f.title, url: f.url, siteUrl: f.siteUrl ?? null })), []);
    expect(xml).toContain('<opml');
    expect(importOpml(xml)).toEqual(feeds);
  });

  it('有文件夹的源装进同名分组（按文件夹顺序、排在前面），未归类的平铺；导入能读回', () => {
    const folders = [{ id: 'd2', name: '设计' }, { id: 'd1', name: '技术' }, { id: 'd3', name: '空的' }];
    const xml = exportOpml([
      { title: '灯下漫笔', url: 'https://dengxia.example.com/feed.xml', siteUrl: 'https://dengxia.example.com', folderId: null },
      { title: '山雨工作室', url: 'https://shanyu.example.org/atom.xml', siteUrl: null, folderId: 'd1' },
      { title: '近观', url: 'https://jinguan.example.net/feed.json', siteUrl: null, folderId: 'd2' },
      { title: '孤儿', url: 'https://orphan.example.com/feed', siteUrl: null, folderId: 'gone' },
    ], folders);

    expect(xml).not.toContain('空的');
    expect(importOpml(xml)).toEqual([
      { title: '近观', url: 'https://jinguan.example.net/feed.json', folder: '设计' },
      { title: '山雨工作室', url: 'https://shanyu.example.org/atom.xml', folder: '技术' },
      { title: '灯下漫笔', url: 'https://dengxia.example.com/feed.xml', siteUrl: 'https://dengxia.example.com' },
      { title: '孤儿', url: 'https://orphan.example.com/feed' },
    ]);
  });

  it('空清单也能导出成合法 OPML', () => {
    expect(importOpml(exportOpml([], []))).toEqual([]);
  });
});
