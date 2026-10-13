/**
 * 模块源码的写入前检查（moduleCheck）与共享的 HTML 规则（wikiModuleSpec）。
 *
 * 覆盖：react 的语法错（带行列）、白名单外 import、动态 import()、远程 / CSS / 相对路径、export-from 与 require
 * 也查、import type 不算、字符串与 JSX 文字里的 import( 不误报、没有可显示的导出 / 大写导出不止一个；
 * html 的外部脚本、ES module、内联事件、javascript: 链接（含字符引用）、脚本内容里的标签不误报；超大小上限；
 * 规范里的两个范例与允许清单。
 */

import { describe, expect, it } from 'vitest';

import { MODULE_ALLOWED_IMPORTS, MODULE_SOURCE_LIMIT, checkModuleHtml } from '../../wikiModuleSpec.js';
import { checkModuleSource, formatModuleIssues } from '../moduleCheck.js';
import { GUIDE_CHECKLIST_EXAMPLE, GUIDE_TIMELINE_EXAMPLE, moduleGuide } from '../moduleGuide.js';

const kinds = (format: string, source: string) => checkModuleSource(format, source).map(issue => issue.kind);

describe('checkModuleSource · react', () => {
  it('干净的组件没有问题：default、Pattern、唯一大写函数导出都行', () => {
    expect(checkModuleSource('react', 'export default function A() { return <p>hi</p> }')).toEqual([]);
    expect(checkModuleSource('react', 'import { Button } from "@/components/ui/button"\nexport function Pattern() { return <Button>x</Button> }')).toEqual([]);
    expect(checkModuleSource('react', 'const helper = 1\nexport const Card = () => <div>{helper}</div>\nexport const data = [1]')).toEqual([]);
  });

  it('语法错误带行列', () => {
    const [issue] = checkModuleSource('react', 'export default function A() {\n  return <div>\n}');
    expect(issue.kind).toBe('syntax');
    expect(issue.line).toBeGreaterThanOrEqual(2);
    expect(issue.column).toBeGreaterThan(0);
  });

  it('白名单外的 import 逐个报出，带行列', () => {
    const issues = checkModuleSource('react', 'import axios from "axios"\nimport _ from \'lodash\'\nexport default () => null');
    expect(issues.map(issue => [issue.kind, issue.detail, issue.line])).toEqual([
      ['import-not-allowed', 'axios', 1],
      ['import-not-allowed', 'lodash', 2],
    ]);
  });

  it('动态 import、远程 URL、CSS、相对路径各自报', () => {
    const source = [
      'import x from "https://esm.sh/react"',
      'import "./style.css"',
      'import { h } from "../helper"',
      'export default function A() { import("lodash"); return null }',
    ].join('\n');
    expect(kinds('react', source)).toEqual(['remote-import', 'css-import', 'relative-import', 'dynamic-import']);
  });

  it('export-from 与 require 的路径也查；import type 只是类型不算', () => {
    const source = 'import type { T } from "types-only"\nexport { a } from "nope"\nconst r = require("also-nope")\nexport default () => null';
    expect(checkModuleSource('react', source).map(issue => issue.detail)).toEqual(['nope', 'also-nope']);
  });

  it('字符串、注释、JSX 文字里的 import( 不误报', () => {
    const source = '// import("x")\nconst s = "import(\'y\')"\nexport default () => <p>don\'t import("z")</p>';
    expect(checkModuleSource('react', source)).toEqual([]);
  });

  it('没有可显示的导出；大写导出不止一个也报', () => {
    expect(kinds('react', 'function A() { return null }')).toEqual(['no-export']);
    const [many] = checkModuleSource('react', 'export function A() { return null }\nexport function B() { return null }');
    expect(many).toMatchObject({ kind: 'no-export', detail: 'A, B' });
  });

  it('超过大小上限', () => {
    expect(kinds('react', `export default () => null // ${'x'.repeat(MODULE_SOURCE_LIMIT)}`)).toEqual(['too-large']);
  });
});

describe('checkModuleSource · html（共享规则）', () => {
  it('干净的片段；脚本内容里的标签不误报', () => {
    expect(checkModuleSource('html', '<p>hi</p><script>const s = "<a onclick=1>";</script><script type="application/json">{}</script>')).toEqual([]);
  });

  it('外部脚本与 ES module', () => {
    expect(kinds('html', '<script src="https://x/a.js"></script>')).toEqual(['external-script']);
    expect(kinds('html', '<script type="module">import "x"</script>')).toEqual(['external-script']);
  });

  it('内联事件与 javascript: 链接（字符引用也认得），带行列', () => {
    const [issue] = checkModuleSource('html', '<p>x</p>\n<button onclick="go()">go</button>');
    expect(issue).toMatchObject({ kind: 'inline-handler', line: 2, column: 9 });
    expect(kinds('html', '<a href="&#106;avascript:alert(1)">x</a>')).toEqual(['inline-handler']);
    expect(kinds('html', '<!-- <a onclick="x"> --><p>ok</p>')).toEqual([]);
  });

  it('超过大小上限', () => {
    expect(checkModuleHtml('x'.repeat(MODULE_SOURCE_LIMIT + 1))?.kind).toBe('too-large');
  });
});

describe('报错文案与写作规范', () => {
  it('报错带行列与问题，并指向规范', () => {
    const text = formatModuleIssues('「计数器」', checkModuleSource('react', 'import axios from "axios"\nexport default () => null'), 'zh');
    expect(text).toMatch(/模块「计数器」没通过编译检查[\s\S]*第 1 行第 19 列：不能 import「axios」[\s\S]*browse_topics\(module="guide"\)/);
    expect(formatModuleIssues('', [{ kind: 'no-export', detail: '' }], 'en')).toMatch(/^Module failed the compile check/);
  });

  it('规范里的两个范例都能过检查；允许清单一项不落', () => {
    expect(checkModuleSource('react', GUIDE_TIMELINE_EXAMPLE)).toEqual([]);
    expect(checkModuleSource('react', GUIDE_CHECKLIST_EXAMPLE)).toEqual([]);
    for (const lang of ['zh', 'en'] as const) {
      const guide = moduleGuide(lang);
      for (const path of MODULE_ALLOWED_IMPORTS) expect(guide).toContain(path);
      expect(guide).toContain('EditableText');
      expect(guide).toContain('useModuleState');
      expect(guide.length).toBeLessThan(8000);
    }
  });
});
