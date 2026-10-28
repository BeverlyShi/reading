/**
 * wikiPhotoFence：照片模块的 Markdown 围栏写法——往返恒等、键顺序固定、坏块与未知键不认、整篇扫描跳过代码块。
 */

import { describe, it, expect } from 'vitest';

import {
  findPhotoFences,
  matchPhotoFence,
  parsePhotoFence,
  serializePhotoFence,
  type PhotoModuleAttrs,
} from '../wikiPhotoFence.js';

const BASE: PhotoModuleAttrs = {
  version: 1,
  album: 'album-1',
  since: 1761600000000,
  photos: ['p1', 'p2', 'p3'],
  groups: null,
  keep: ['p2'],
  layout: 'block',
  width: 100,
};

describe('serializePhotoFence / parsePhotoFence', () => {
  it('往返恒等，块体是单行 JSON、键顺序固定', () => {
    const text = serializePhotoFence(BASE);
    expect(text).toBe(
      '```reading-photos {"version":1}\n'
      + '{"album":"album-1","since":1761600000000,"photos":["p1","p2","p3"],"groups":null,"keep":["p2"]}\n'
      + '```',
    );
    expect(parsePhotoFence(text)).toEqual(BASE);
    expect(matchPhotoFence(`${text}\n\n后文`)).toBe(text);
  });

  it('分组也往返；组名里的反引号与换行不破坏围栏', () => {
    const attrs: PhotoModuleAttrs = { ...BASE, groups: [{ name: '10 月 20 日 ```\n夜', photos: ['p1'] }, { name: '其他', photos: ['p2', 'p3'] }] };
    const text = serializePhotoFence(attrs);
    expect(text.split('\n')).toHaveLength(3);
    expect(parsePhotoFence(text)).toEqual(attrs);
  });

  it('缺省的 groups / keep / layout / width 补成 null / [] / 居中 / 整宽', () => {
    expect(parsePhotoFence('```reading-photos {"version":1}\n{"album":"a","since":0,"photos":[]}\n```'))
      .toEqual({ version: 1, album: 'a', since: 0, photos: [], groups: null, keep: [], layout: 'block', width: 100 });
  });

  it('排版不是缺省值才写进信息串，往返恒等', () => {
    const attrs: PhotoModuleAttrs = { ...BASE, layout: 'left', width: 60 };
    const text = serializePhotoFence(attrs);
    expect(text.split('\n')[0]).toBe('```reading-photos {"version":1,"layout":"left","width":60}');
    expect(parsePhotoFence(text)).toEqual(attrs);
  });

  it.each([
    ['JSON 坏了', '```reading-photos {"version":1}\n{"album":\n```'],
    ['版本不对', '```reading-photos {"version":2}\n{"album":"a","since":0,"photos":[]}\n```'],
    ['没有信息串', '```reading-photos\n{"album":"a","since":0,"photos":[]}\n```'],
    ['album 为空', '```reading-photos {"version":1}\n{"album":"","since":0,"photos":[]}\n```'],
    ['photos 不是字符串数组', '```reading-photos {"version":1}\n{"album":"a","since":0,"photos":[1]}\n```'],
    ['since 不是数', '```reading-photos {"version":1}\n{"album":"a","since":"x","photos":[]}\n```'],
    ['组形状不对', '```reading-photos {"version":1}\n{"album":"a","since":0,"photos":[],"groups":[{"name":1,"photos":[]}]}\n```'],
    ['块体未知键', '```reading-photos {"version":1}\n{"album":"a","since":0,"photos":[],"extra":1}\n```'],
    ['排版不认识', '```reading-photos {"version":1,"layout":"float"}\n{"album":"a","since":0,"photos":[]}\n```'],
    ['宽度越界', '```reading-photos {"version":1,"width":10}\n{"album":"a","since":0,"photos":[]}\n```'],
    ['信息串未知键', '```reading-photos {"version":1,"x":1}\n{"album":"a","since":0,"photos":[]}\n```'],
    ['组里未知键', '```reading-photos {"version":1}\n{"album":"a","since":0,"photos":[],"groups":[{"name":"g","photos":[],"x":1}]}\n```'],
    ['没闭合', '```reading-photos {"version":1}\n{"album":"a","since":0,"photos":[]}'],
  ])('坏块返回 null：%s', (_label, block) => {
    expect(parsePhotoFence(block)).toBeNull();
  });
});

describe('findPhotoFences', () => {
  it('找到行首与列表项里的，跳过普通代码块与自定义模块块体', () => {
    const block = serializePhotoFence(BASE);
    const indented = block.split('\n').map(line => `  ${line}`).join('\n');
    const md = [
      '开头',
      '',
      block,
      '',
      '````md',
      block,
      '````',
      '',
      '````reading-module {"version":1,"title":"t","format":"html","layout":"block","width":100}',
      block,
      '````',
      '',
      '- 列表项',
      '',
      indented,
      '',
      '结尾',
    ].join('\n');
    const found = findPhotoFences(md);
    expect(found.map(f => f.raw)).toEqual([block, indented]);
    for (const f of found) expect(md.slice(f.start, f.end)).toBe(f.raw);
    expect(parsePhotoFence(found[1].raw)).toEqual(BASE);
  });
});
