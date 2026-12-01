/**
 * wikiModuleFence：自定义模块的 Markdown 围栏写法——序列化/解析恒等、键顺序稳定、坏块不认、整篇扫描跳过代码块。
 */

import { describe, it, expect } from 'vitest';

import {
  MODULE_FENCE_LANG,
  countModuleFenceOpens,
  findModuleFences,
  matchModuleFence,
  parseModuleFence,
  serializeModuleFence,
  type ModuleFenceAttrs,
} from '../wikiModuleFence.js';

const BASE = { version: 1, title: '时间线', format: 'react', layout: 'left', width: 60, html: '', code: '', state: {}, texts: {} };

/** 解析结果补上序列化时省掉的空值，与原属性逐项比较 */
function roundtrip(attrs: ModuleFenceAttrs): ModuleFenceAttrs {
  const text = serializeModuleFence(attrs);
  expect(matchModuleFence(`${text}\n\n后文`)).toBe(text);
  const parsed = parseModuleFence(text);
  expect(parsed).not.toBeNull();
  return { html: '', code: '', state: {}, texts: {}, ...parsed!.attrs };
}

describe('serializeModuleFence / parseModuleFence 恒等', () => {
  it.each([
    ['空源码', ''],
    ['单行', 'export function Pattern() { return null; }'],
    ['以换行结尾', 'const a = 1;\n'],
    ['只有换行', '\n'],
    ['中间有空行', 'a\n\n\nb'],
    ['含三个反引号', 'const md = `\n```js\nx\n```\n`;'],
    ['含四个反引号', 'const md = "````";\n````\n'],
    ['行首空白与制表符', '  indented\n\ttabbed\n'],
    ['中文', '<h3>计数器示例</h3>\n<p>点击后自动保存。</p>'],
  ])('%s', (_name, code) => {
    const attrs = { ...BASE, code };
    expect(roundtrip(attrs)).toEqual(attrs);
  });

  it('html 格式的源码进块体', () => {
    const attrs = { ...BASE, format: 'html', html: '<button>+</button>\n<script>let n = `${1}`;</script>' };
    const text = serializeModuleFence(attrs);
    expect(text.split('\n')[1]).toBe('<button>+</button>');
    expect(roundtrip(attrs)).toEqual(attrs);
  });

  it('两份源码都在：非当前格式那份进 JSON', () => {
    const attrs = { ...BASE, code: 'export default () => <b>`x`</b>;', html: '<p>```旧版```</p>' };
    const text = serializeModuleFence(attrs);
    expect(text.split('\n')[0]).toContain('"html":"<p>\\u0060\\u0060\\u0060旧版\\u0060\\u0060\\u0060</p>"');
    expect(roundtrip(attrs)).toEqual(attrs);
  });

  it('state / texts / title 里的反引号写成 \\u0060，读回原样', () => {
    const attrs = {
      ...BASE,
      title: '`模块`',
      code: 'x',
      state: { snippet: '```js\n1\n```', nested: { list: [1, '`', null] } },
      texts: { hint: '按 ` 键' },
    };
    const open = serializeModuleFence(attrs).split('\n')[0];
    expect(open.slice(3)).not.toContain('`');
    expect(roundtrip(attrs)).toEqual(attrs);
  });

  it('component 紧跟在 width 后写进 JSON，读回原样；空值不写', () => {
    const attrs = { ...BASE, code: 'x', component: { id: 'timeline', version: 2, base: '时间线 v1' } };
    const text = serializeModuleFence(attrs);
    expect(text.split('\n')[0]).toContain('"width":60,"component":{"id":"timeline","version":2,"base":"时间线 v1"}');
    expect(roundtrip(attrs)).toEqual(attrs);
    expect(serializeModuleFence({ ...BASE, code: 'x', component: null })).not.toContain('component');
    expect(serializeModuleFence({ ...BASE, code: 'x', component: {} })).not.toContain('component');
  });

  it('id / permissions 紧跟在 width 后写进 JSON，读回原样；空值不写', () => {
    const attrs = { ...BASE, code: 'x', id: 'route-plan', permissions: ['data', 'files'] };
    const text = serializeModuleFence(attrs);
    // 权限按 files / data / assistant 的固定顺序写
    expect(text.split('\n')[0]).toContain('"width":60,"id":"route-plan","permissions":["files","data"]}');
    expect(roundtrip(attrs)).toEqual({ ...attrs, permissions: ['files', 'data'] });
    expect(serializeModuleFence({ ...BASE, code: 'x', id: null, permissions: [] })).toBe(serializeModuleFence({ ...BASE, code: 'x' }));
    expect(serializeModuleFence({ ...BASE, code: 'x', id: 'Bad ID' })).not.toContain('"id"');
  });

  it('permissions 里认不得的权限读写时都丢掉', () => {
    expect(serializeModuleFence({ ...BASE, code: 'x', permissions: ['network', 'data', 'data'] }).split('\n')[0]).toContain('"permissions":["data"]');
    expect(serializeModuleFence({ ...BASE, code: 'x', permissions: ['network'] })).not.toContain('permissions');
    const parsed = parseModuleFence('```reading-module {"version":1,"format":"react","permissions":["assistant","shell"]}\nx\n```');
    expect(parsed?.attrs.permissions).toEqual(['assistant']);
  });

  it('没有 id / permissions 的老页面逐字节往返', () => {
    const old = '```reading-module {"version":1,"title":"t","format":"react","layout":"left","width":60,"state":{"n":1}}\nc\n```';
    expect(serializeModuleFence({ id: null, permissions: [], html: '', code: '', state: {}, texts: {}, ...parseModuleFence(old)!.attrs })).toBe(old);
  });

  it('围栏比源码里最长的反引号串多一个', () => {
    expect(serializeModuleFence({ ...BASE, code: 'a' }).startsWith(`\`\`\`${MODULE_FENCE_LANG} `)).toBe(true);
    const text = serializeModuleFence({ ...BASE, code: '`````' });
    expect(text.startsWith('``````reading-module ')).toBe(true);
    expect(text.endsWith('\n``````')).toBe(true);
  });

  it('键顺序固定，空的 state / texts / 另一份源码不写', () => {
    const text = serializeModuleFence({ texts: {}, state: { n: 1 }, html: '', code: 'c', width: 60, layout: 'left', format: 'react', title: 't', version: 1 });
    expect(text).toBe('```reading-module {"version":1,"title":"t","format":"react","layout":"left","width":60,"state":{"n":1}}\nc\n```');
    const full = serializeModuleFence({ ...BASE, html: 'h', code: 'c', state: { n: 1 }, texts: { a: 'b' } });
    expect(Object.keys(JSON.parse(full.split('\n')[0].slice('```reading-module '.length))))
      .toEqual(['version', 'title', 'format', 'layout', 'width', 'state', 'texts', 'html']);
  });

  it('空源码：开围栏后紧跟闭围栏', () => {
    expect(serializeModuleFence({ ...BASE, code: '' }).split('\n')).toHaveLength(2);
  });
});

describe('坏块', () => {
  it.each([
    ['JSON 坏了', '```reading-module {"version":1,\nx\n```'],
    ['没有 JSON', '```reading-module\nx\n```'],
    ['JSON 不是对象', '```reading-module [1]\nx\n```'],
    ['JSON 里又有当前源码', '```reading-module {"format":"react","code":"y"}\nx\n```'],
    ['闭围栏太短', '````reading-module {}\nx\n```'],
    ['不是模块', '```js {}\nx\n```'],
  ])('%s → parse 返回 null', (_name, block) => {
    expect(parseModuleFence(block)).toBeNull();
  });

  it('没闭合返回 null；JSON 坏了也照样认领整段（交给上层原样保管）', () => {
    expect(matchModuleFence('```reading-module {}\nx\n')).toBeNull();
    expect(matchModuleFence('````reading-module {}\nx\n```\n')).toBeNull();
    expect(matchModuleFence('```reading-module {"a":\nx\n```  \n后文')).toBe('```reading-module {"a":\nx\n```  ');
  });

  it('信息串里有反引号、语言名不同都不认', () => {
    expect(matchModuleFence('```reading-module {"a":"`"}\nx\n```')).toBeNull();
    expect(matchModuleFence('```reading-modules {}\nx\n```')).toBeNull();
    expect(matchModuleFence(' ```reading-module {}\nx\n```')).toBeNull();
  });
});

describe('findModuleFences', () => {
  it('找出行首的模块块，跳过普通代码块里举例的', () => {
    const a = serializeModuleFence({ ...BASE, code: 'first' });
    const b = serializeModuleFence({ ...BASE, format: 'html', html: '<p>```</p>' });
    const md = [
      '# 标题',
      '',
      a,
      '',
      '````md',
      '```reading-module {"version":1}',
      'not a module',
      '```',
      '````',
      '',
      '~~~',
      '```reading-module {}',
      'x',
      '```',
      '~~~',
      '',
      b,
      '',
      '- 列表',
    ].join('\n');
    const found = findModuleFences(md);
    expect(found.map(f => f.raw)).toEqual([a, b]);
    for (const f of found) expect(md.slice(f.start, f.end)).toBe(f.raw);
  });

  it('没闭合的模块开围栏当代码块，后面的都不算', () => {
    const ok = serializeModuleFence({ ...BASE, code: 'x' });
    expect(findModuleFences(`\`\`\`\`reading-module {}\ny\n\n${ok}`)).toEqual([]);
  });

  it('相邻两块都找到', () => {
    const a = serializeModuleFence({ ...BASE, code: '1' });
    const b = serializeModuleFence({ ...BASE, code: '2' });
    expect(findModuleFences(`${a}\n\n${b}`).map(f => f.raw)).toEqual([a, b]);
    expect(findModuleFences(`${a}\n${b}`).map(f => f.raw)).toEqual([a, b]);
  });

  it('列表项里带缩进的模块也找到，范围含缩进；引用块里的不找', () => {
    const block = serializeModuleFence({ ...BASE, code: 'line1\n\n  ```x```\nline3' });
    const indented = block.split('\n').map(line => (line ? `  ${line}` : line)).join('\n');
    const quoted = block.split('\n').map(line => `> ${line}`).join('\n');
    const md = `- 项\n${indented}\n- 乙\n\n${quoted}\n`;
    const found = findModuleFences(md);
    expect(found.map(f => f.raw)).toEqual([indented]);
    expect(md.slice(found[0].start, found[0].end)).toBe(indented);
    expect(md[found[0].start - 1]).toBe('\n');
  });

  it('缩进模块的闭围栏可以比开围栏缩进少，不能更多', () => {
    expect(findModuleFences('    ```reading-module {}\n    x\n  ```').map(f => f.raw))
      .toEqual(['    ```reading-module {}\n    x\n  ```']);
    expect(findModuleFences('  ```reading-module {}\n  x\n    ```')).toEqual([]);
  });

  it('列表里缩进的普通代码块里举例的不算', () => {
    expect(findModuleFences('- 项\n\n      ```md\n      ```reading-module {}\n      x\n      ```')).toEqual([]);
  });
});

describe('countModuleFenceOpens', () => {
  it('行首、列表、引用块里的模块都数，没闭合的也数', () => {
    const block = serializeModuleFence({ ...BASE, code: '```js\n1\n```' });
    const quoted = block.split('\n').map(line => `> ${line}`).join('\n');
    const indented = block.split('\n').map(line => `  ${line}`).join('\n');
    expect(countModuleFenceOpens(`${block}\n\n- 项\n${indented}\n\n${quoted}\n\n\`\`\`reading-module {}\nx`)).toBe(4);
  });

  it('普通代码块与模块块体里出现的开围栏不数', () => {
    const inner = serializeModuleFence({ ...BASE, code: '```reading-module {}\nx\n```' });
    const outer = serializeModuleFence({ ...BASE, code: inner });
    expect(countModuleFenceOpens(outer)).toBe(1);
    expect(countModuleFenceOpens('````md\n```reading-module {}\nx\n```\n````\n~~~\n```reading-module\n~~~')).toBe(0);
    expect(countModuleFenceOpens('```reading-modules {}\nx\n```')).toBe(0);
  });
});
