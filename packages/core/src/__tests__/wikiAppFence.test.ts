/**
 * wikiAppFence：应用视窗块的 Markdown 围栏写法——往返恒等、键顺序固定、缺省补齐、坏块与未知键不认、整篇扫描跳过代码块。
 */

import { describe, it, expect } from 'vitest';

import {
  findAppFences,
  matchAppFence,
  parseAppFence,
  serializeAppFence,
  type AppModuleAttrs,
} from '../wikiAppFence.js';

const BASE: AppModuleAttrs = { version: 1, app: 'notes', project: null, layout: 'block', width: 100 };

const fence = (meta: string) => `\`\`\`reading-app ${meta}\n\`\`\``;

describe('serializeAppFence / parseAppFence', () => {
  it('往返恒等，信息串五个键、顺序固定，块体为空', () => {
    const text = serializeAppFence(BASE);
    expect(text).toBe('```reading-app {"version":1,"app":"notes","project":null,"layout":"block","width":100}\n```');
    expect(parseAppFence(text)).toEqual(BASE);
    expect(matchAppFence(`${text}\n\n后文`)).toBe(text);

    const other: AppModuleAttrs = { version: 1, app: 'my-app-2', project: 'p1', layout: 'right', width: 40 };
    expect(parseAppFence(serializeAppFence(other))).toEqual(other);
  });

  it('缺省键补齐：project / layout / width', () => {
    expect(parseAppFence(fence('{"version":1,"app":"notes"}'))).toEqual(BASE);
  });

  it('块体只有空行也认', () => {
    expect(parseAppFence('```reading-app {"version":1,"app":"notes"}\n\n```')).toEqual(BASE);
  });

  it('坏块不认', () => {
    const bad = [
      fence('{"version":2,"app":"notes"}'),
      fence('{"version":1}'),
      fence('{"version":1,"app":"Notes"}'),
      fence('{"version":1,"app":"no_tes"}'),
      fence(`{"version":1,"app":"${'a'.repeat(41)}"}`),
      fence('{"version":1,"app":""}'),
      fence('{"version":1,"app":"notes","project":1}'),
      fence('{"version":1,"app":"notes","project":""}'),
      fence('{"version":1,"app":"notes","layout":"float"}'),
      fence('{"version":1,"app":"notes","width":24}'),
      fence('{"version":1,"app":"notes","width":101}'),
      fence('{"version":1,"app":"notes","width":50.5}'),
      fence('{"version":1,"app":"notes","extra":true}'),
      fence('{oops'),
      fence('[1]'),
      '```reading-app\n```',
      '```reading-app {"version":1,"app":"notes"}\nbody\n```',
      '```reading-app {"version":1,"app":"notes"}',
    ];
    for (const text of bad) expect(parseAppFence(text), text).toBeNull();
    expect(parseAppFence(fence(`{"version":1,"app":"${'a'.repeat(40)}"}`))?.app).toBe('a'.repeat(40));
  });

  it('列表项里带缩进的块也认', () => {
    const text = serializeAppFence(BASE).split('\n').map(line => `  ${line}`).join('\n');
    expect(parseAppFence(text)).toEqual(BASE);
  });

  it('matchAppFence 不认别的围栏、不认没闭合的', () => {
    expect(matchAppFence('```reading-apps {}\n```')).toBeNull();
    expect(matchAppFence('```reading-photos {"version":1}\n{}\n```')).toBeNull();
    expect(matchAppFence('```reading-app {"version":1,"app":"notes"}\n没闭合')).toBeNull();
  });
});

describe('findAppFences', () => {
  it('找行首与列表项里的，跳过普通代码块内部', () => {
    const block = serializeAppFence(BASE);
    const md = [
      '# 标题',
      '',
      block,
      '',
      '````md',
      block,
      '````',
      '',
      '- 列表项',
      '',
      block.split('\n').map(line => `  ${line}`).join('\n'),
      '',
      '> ```reading-app {"version":1,"app":"notes"}',
      '> ```',
    ].join('\n');
    const found = findAppFences(md);
    expect(found).toHaveLength(2);
    for (const item of found) {
      expect(md.slice(item.start, item.end)).toBe(item.raw);
      expect(parseAppFence(item.raw)).toEqual(BASE);
    }
  });
});
