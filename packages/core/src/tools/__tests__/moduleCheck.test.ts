/**
 * 模块源码的写入前检查（moduleCheck）与共享的 HTML 规则（wikiModuleSpec）。
 *
 * 覆盖：react 的语法错（带行列）、白名单外 import、动态 import()、远程 / CSS / 相对路径、export-from 与 require
 * 也查、import type 不算、字符串与 JSX 文字里的 import( 不误报、没有可显示的导出 / 大写导出不止一个；
 * html 的外部脚本、ES module、内联事件、javascript: 链接（含字符引用）、脚本内容里的标签不误报；超大小上限；
 * 报错文案指向 skill（skill 正文与允许清单的对齐在根目录 tests/pluginSkills.test.ts）。
 */

import { describe, expect, it } from 'vitest';

import { MODULE_SOURCE_LIMIT, checkModuleHtml, moduleAttrIssue, unknownModuleAttrKeys } from '../../wikiModuleSpec.js';
import { checkModuleAppUse, checkModuleSource, formatModuleIssues } from '../moduleCheck.js';

const kinds = async (format: string, source: string) => (await checkModuleSource(format, source)).map(issue => issue.kind);

describe('checkModuleSource · react', () => {
  it('干净的组件没有问题：default、Pattern、唯一大写函数导出都行', async () => {
    expect(await checkModuleSource('react', 'export default function A() { return <p>hi</p> }')).toEqual([]);
    expect(await checkModuleSource('react', 'import { Button } from "@/components/ui/button"\nexport function Pattern() { return <Button>x</Button> }')).toEqual([]);
    expect(await checkModuleSource('react', 'const helper = 1\nexport const Card = () => <div>{helper}</div>\nexport const data = [1]')).toEqual([]);
  });

  it('语法错误带行列', async () => {
    const [issue] = await checkModuleSource('react', 'export default function A() {\n  return <div>\n}');
    expect(issue.kind).toBe('syntax');
    expect(issue.line).toBeGreaterThanOrEqual(2);
    expect(issue.column).toBeGreaterThan(0);
  });

  it('白名单外的 import 逐个报出，带行列', async () => {
    const issues = await checkModuleSource('react', 'import axios from "axios"\nimport _ from \'lodash\'\nexport default () => null');
    expect(issues.map(issue => [issue.kind, issue.detail, issue.line])).toEqual([
      ['import-not-allowed', 'axios', 1],
      ['import-not-allowed', 'lodash', 2],
    ]);
  });

  it('动态 import、远程 URL、CSS、相对路径各自报', async () => {
    const source = [
      'import x from "https://esm.sh/react"',
      'import "./style.css"',
      'import { h } from "../helper"',
      'export default function A() { import("lodash"); return null }',
    ].join('\n');
    expect(await kinds('react', source)).toEqual(['remote-import', 'css-import', 'relative-import', 'dynamic-import']);
  });

  it('export-from 与 require 的路径也查；import type 只是类型不算', async () => {
    const source = 'import type { T } from "types-only"\nexport { a } from "nope"\nconst r = require("also-nope")\nexport default () => null';
    expect((await checkModuleSource('react', source)).map(issue => issue.detail)).toEqual(['nope', 'also-nope']);
  });

  it('字符串、注释、JSX 文字里的 import( 不误报', async () => {
    const source = '// import("x")\nconst s = "import(\'y\')"\nexport default () => <p>don\'t import("z")</p>';
    expect(await checkModuleSource('react', source)).toEqual([]);
  });

  it('没有可显示的导出；大写导出不止一个也报', async () => {
    expect(await kinds('react', 'function A() { return null }')).toEqual(['no-export']);
    const [many] = await checkModuleSource('react', 'export function A() { return null }\nexport function B() { return null }');
    expect(many).toMatchObject({ kind: 'no-export', detail: 'A, B' });
  });

  it('超过大小上限', async () => {
    expect(await kinds('react', `export default () => null // ${'x'.repeat(MODULE_SOURCE_LIMIT)}`)).toEqual(['too-large']);
  });
});

describe('checkModuleSource · html（共享规则）', () => {
  it('干净的片段；脚本内容里的标签不误报', async () => {
    expect(await checkModuleSource('html', '<p>hi</p><script>const s = "<a onclick=1>";</script><script type="application/json">{}</script>')).toEqual([]);
  });

  it('外部脚本与 ES module', async () => {
    expect(await kinds('html', '<script src="https://x/a.js"></script>')).toEqual(['external-script']);
    expect(await kinds('html', '<script type="module">import "x"</script>')).toEqual(['external-script']);
  });

  it('内联事件与 javascript: 链接（字符引用也认得），带行列', async () => {
    const [issue] = await checkModuleSource('html', '<p>x</p>\n<button onclick="go()">go</button>');
    expect(issue).toMatchObject({ kind: 'inline-handler', line: 2, column: 9 });
    expect(await kinds('html', '<a href="&#106;avascript:alert(1)">x</a>')).toEqual(['inline-handler']);
    expect(await kinds('html', '<!-- <a onclick="x"> --><p>ok</p>')).toEqual([]);
  });

  it('超过大小上限', async () => {
    expect(checkModuleHtml('x'.repeat(MODULE_SOURCE_LIMIT + 1))?.kind).toBe('too-large');
  });
});

describe('moduleAttrIssue（app 与 MCP 共用的属性规则）', () => {
  it('合法属性返回 null，缺省字段不查', () => {
    expect(moduleAttrIssue({})).toBeNull();
    expect(moduleAttrIssue({ version: 1, title: 't', format: 'react', layout: 'left', width: 25, state: { a: [1] }, texts: { a: 'b' } })).toBeNull();
  });

  it('逐字段报出第一个不合法的', () => {
    expect(moduleAttrIssue({ version: 2 })).toBe('version');
    expect(moduleAttrIssue({ format: 'vue' })).toBe('format');
    expect(moduleAttrIssue({ code: 1 })).toBe('code');
    expect(moduleAttrIssue({ title: 'x'.repeat(121) })).toBe('title');
    expect(moduleAttrIssue({ state: { n: Number.NaN } })).toBe('state');
    expect(moduleAttrIssue({ state: { big: 'x'.repeat(64 * 1024) } })).toBe('state');
    expect(moduleAttrIssue({ texts: { a: 1 } })).toBe('texts');
    expect(moduleAttrIssue({ layout: 'center' })).toBe('layout');
    expect(moduleAttrIssue({ width: 101 })).toBe('width');
    expect(moduleAttrIssue({ width: Number.POSITIVE_INFINITY })).toBe('width');
    expect(unknownModuleAttrKeys({ title: 'x', color: 'red' })).toEqual(['color']);
    expect(moduleAttrIssue({ component: { id: 'timeline', version: 3, base: '时间线 v1' } })).toBeNull();
    expect(moduleAttrIssue({ component: null })).toBeNull();
    expect(unknownModuleAttrKeys({ component: { id: 'a', version: 1 } })).toEqual([]);
    for (const component of [{ id: '', version: 1 }, { id: 'a/b', version: 1 }, { id: 'x'.repeat(81), version: 1 }, { id: 'a', version: 0 },
      { id: 'a', version: '1' }, { id: 'a', version: 1, base: 'x'.repeat(121) }, { id: 'a', version: 1, other: true }, [], 'a']) {
      expect(moduleAttrIssue({ component })).toBe('component');
    }
  });

  it('id 合字符集；permissions 是字符串数组（认不得的名字不算错）', () => {
    expect(unknownModuleAttrKeys({ id: 'a', permissions: [] })).toEqual([]);
    for (const id of ['plan', '0', 'route-1', 'a'.repeat(40), null]) expect(moduleAttrIssue({ id })).toBeNull();
    for (const id of ['', '-a', 'A', 'a_b', 'a/b', 'a'.repeat(41), 1]) expect(moduleAttrIssue({ id })).toBe('id');
    expect(moduleAttrIssue({ permissions: ['data', 'files', 'assistant', 'other'] })).toBeNull();
    for (const permissions of ['data', [1], {}, null, Array(17).fill('data')]) expect(moduleAttrIssue({ permissions })).toBe('permissions');
  });
});

describe('报错文案与写作规范', () => {
  it('报错带行列与问题，并指向规范', async () => {
    const text = formatModuleIssues('「计数器」', await checkModuleSource('react', 'import axios from "axios"\nexport default () => null'), 'zh');
    expect(text).toMatch(/模块「计数器」没通过编译检查[\s\S]*第 1 行第 19 列：不能 import「axios」[\s\S]*@\/components\/ui\/editable-text[\s\S]*交互模块写作规范」skill/);
    expect(formatModuleIssues('', [{ kind: 'no-export', detail: '' }], 'en')).toMatch(/^Module failed the compile check/);
  });
});

describe('checkModuleAppUse · 调用 app 动作的权限自查', () => {
  it('callApp / readingModule.call / useTopicData 要的权限没声明 → missing；声明齐了、有 id 就没事', () => {
    const code = "import { callApp, useTopicData } from '@/lib/reading-app'\n"
      + "const [plan] = useTopicData('plan', {})\ncallApp('files.createPage', { path: 'x' })\ncallApp(\"page.open\", { path: 'y' })";
    expect(checkModuleAppUse(code, { id: 'route' })).toEqual({ missing: ['files', 'data'], unknown: [], needsId: false });
    expect(checkModuleAppUse(code, { id: 'route', permissions: ['data', 'files'] })).toBeNull();
    const html = "<script>window.readingModule.call('assistant.run', {}); readingModule?.call(`data.read`, {})</script>";
    expect(checkModuleAppUse(html, { id: 'q', permissions: ['data'] })).toEqual({ missing: ['assistant'], unknown: [], needsId: false });
  });

  it('认不得的动作名列出来；只用 page.open 不要权限也不要 id', () => {
    expect(checkModuleAppUse("callApp('file.create', {}); callApp('file.create')", { id: 'a' }))
      .toEqual({ missing: [], unknown: ['file.create'], needsId: false });
    expect(checkModuleAppUse("callApp('page.open', { path: 'x' })", {})).toBeNull();
  });

  it('用到或声明了权限却没有 id → needsId', () => {
    expect(checkModuleAppUse("useTopicData('plan', {})", { permissions: ['data'] })).toEqual({ missing: [], unknown: [], needsId: true });
    expect(checkModuleAppUse('export default () => null', { permissions: ['files'] })?.needsId).toBe(true);
    expect(checkModuleAppUse('export default () => null', {})).toBeNull();
  });
});
