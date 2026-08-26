/**
 * componentManifest.test.ts — 组件代码契约的解析验收（画布交互重构 · 批 2）
 *
 * 解析器是组件库的门神：库里只允许存「解析得通」的组件，所以每种坏法都得有明确说法。
 * 正例直接用产品认过的样例常量（SAMPLE_COMPONENT），两边共用一份不会走散。
 */
import { describe, it, expect } from 'vitest';
import {
  DEFAULT_COMPONENT_HEIGHT, buildComponentSrcdoc, defaultsOf, fieldsLabel, findRemoteRefs,
  hasDynamicImport, parseComponent,
} from '../canvas/componentManifest';
import { SAMPLE_COMPONENT } from '../canvas/componentSample';

/** 拼一段最小可用的组件代码：头部 JSON 由调用方给（想给什么坏值都行） */
const withHeader = (json: string, body = '<div>hi</div>') => `<!--@component\n${json}\n-->\n${body}`;

describe('parseComponent · 正例', () => {
  it('AC-样例：说明书与组件体各归各位', () => {
    const r = parseComponent(SAMPLE_COMPONENT);

    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.manifest.name).toBe('旅行行程');
    expect(r.manifest.height).toBe(220);
    expect(r.manifest.fields).toHaveLength(7);
    expect(r.manifest.fields[0]).toEqual({ key: 'date', label: '日期', default: 'Sun, 2 Feb 2025' });
    // 组件体是说明书之后的整段，说明书头本身不能混进去
    expect(r.body).not.toContain('@component');
    expect(r.body).toContain('window.DATA');
  });

  it('AC-回落 height：没给 / 给了非正数都回到默认高', () => {
    const noHeight = parseComponent(withHeader('{"name":"甲"}'));
    const badHeight = parseComponent(withHeader('{"name":"乙","height":-40}'));

    expect(noHeight.ok && noHeight.manifest.height).toBe(DEFAULT_COMPONENT_HEIGHT);
    expect(badHeight.ok && badHeight.manifest.height).toBe(DEFAULT_COMPONENT_HEIGHT);
    // 小数高度取整（iframe 高度用 px，留小数没意义）
    const frac = parseComponent(withHeader('{"name":"丙","height":220.6}'));
    expect(frac.ok && frac.manifest.height).toBe(221);
  });

  it('AC-字段校验：没 key 的项丢掉，label / default 缺了各有兜底', () => {
    const r = parseComponent(withHeader(
      '{"name":"甲","fields":[{"key":"a"},{"label":"没有 key"},{"key":"b","label":"乙","default":3}]}',
    ));

    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.manifest.fields).toEqual([
      { key: 'a', label: 'a', default: '' },
      { key: 'b', label: '乙', default: '3' },
    ]);
  });

  it('AC-fields 不是数组：当没声明字段，不报错', () => {
    const r = parseComponent(withHeader('{"name":"甲","fields":"日期"}'));

    expect(r.ok && r.manifest.fields).toEqual([]);
  });
});

describe('parseComponent · 反例', () => {
  it('AC-缺说明书头：报「没有找到说明书头」', () => {
    const r = parseComponent('<div>光有代码没有头</div>');

    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toContain('说明书头');
  });

  it('AC-坏 JSON：报解析失败', () => {
    const r = parseComponent(withHeader('{"name":"甲",}'));

    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toContain('说明书 JSON 解析失败');
  });

  it('AC-缺 name：报缺少 name', () => {
    const blank = parseComponent(withHeader('{"name":"   "}'));
    const missing = parseComponent(withHeader('{"height":200}'));

    expect(blank.ok).toBe(false);
    expect(missing.ok).toBe(false);
    if (missing.ok) return;
    expect(missing.error).toContain('name');
  });

  it('AC-说明书是数组 / 组件体为空：都不给过', () => {
    expect(parseComponent(withHeader('[1,2,3]')).ok).toBe(false);
    expect(parseComponent(withHeader('{"name":"甲"}', '   \n  ')).ok).toBe(false);
  });
});

describe('沙箱文档与小工具', () => {
  it('AC-注入：数据经 window.DATA 进沙箱，组件体原样跟在后面', () => {
    const html = buildComponentSrcdoc('<div id="a"></div>', { a: '甲' });

    expect(html).toContain('window.DATA = {"a":"甲"}');
    expect(html).toContain('<div id="a"></div>');
  });

  it('AC-防提前闭合：数据里的 </ 被打断，不会把注入脚本截断', () => {
    const html = buildComponentSrcdoc('<div></div>', { a: '</script><img src=x>' });

    expect(html).not.toContain('</script><img');
    expect(html).toContain('<\\/script>');
  });

  it('AC-禁网：srcdoc 是完整文档，head 里带禁网 CSP', () => {
    const html = buildComponentSrcdoc('<div></div>', {});

    // meta CSP 只在 head 里生效，所以必须是完整文档结构而不是裸片段
    expect(html.startsWith('<!doctype html><html><head>')).toBe(true);
    expect(html).toContain('<meta http-equiv="Content-Security-Policy"');
    expect(html).toContain("default-src 'none'");
    expect(html).toContain("script-src 'unsafe-inline'");
    expect(html).toContain('img-src data:');
    // 组件体落在 body 里，注入脚本落在 head 里
    expect(html).toContain('<body><div></div></body></html>');
  });

  it('AC-token：宿主的 --canvas-* 注进 :root，脏值与坏名字被挡在外面', () => {
    const html = buildComponentSrcdoc('<div></div>', {}, {
      '--canvas-accent': '#3457d5',
      '--canvas-shadow-card': '0 1px 2px rgba(30,41,80,.05), 0 8px 22px rgba(30,41,80,.08)',
      '--canvas-font-body': 'system-ui, -apple-system, "PingFang SC", sans-serif',
      '--canvas-evil': 'red;}body{background:red',
      '--canvas-remote': 'url(https://evil.example/x.png)',
      'canvas-no-dashes': '#fff',
    });

    expect(html).toContain('<style>:root{');
    expect(html).toContain('--canvas-accent:#3457d5;');
    expect(html).toContain('--canvas-shadow-card:0 1px 2px rgba(30,41,80,.05), 0 8px 22px rgba(30,41,80,.08);');
    expect(html).toContain('--canvas-font-body:system-ui, -apple-system, "PingFang SC", sans-serif;');
    expect(html).not.toContain('--canvas-evil');
    expect(html).not.toContain('--canvas-remote');
    expect(html).not.toContain('canvas-no-dashes');
    // CSP meta 仍在最前，token 样式跟在它后面
    expect(html.indexOf('Content-Security-Policy')).toBeLessThan(html.indexOf(':root{'));
  });

  it('AC-token 缺席：没有可用 token 就不写这个 style 标签', () => {
    expect(buildComponentSrcdoc('<div></div>', {})).not.toContain(':root{');
    expect(buildComponentSrcdoc('<div></div>', {}, { '--canvas-evil': '</style>' })).not.toContain(':root{');
  });

  it('AC-源码检查：动态 import / importScripts 一律算数', () => {
    expect(hasDynamicImport('var m = import("https://evil.example.com/x.js")')).toBe(true);
    expect(hasDynamicImport('importScripts("//cdn.example.com/a.js")')).toBe(true);
    expect(hasDynamicImport('<div>正常组件</div><script>window.DATA</script>')).toBe(false);
  });

  it('AC-远程引用：http / https / 协议相对都认，data 与相对路径不认', () => {
    expect(findRemoteRefs('<img src="https://cdn.example.com/a.png">')).toEqual(['https://cdn.example.com/a.png']);
    expect(findRemoteRefs('<script src="http://a.cn/x.js"></script>')).toEqual(['http://a.cn/x.js']);
    expect(findRemoteRefs('<link href="//fonts.example.com/f.css">')).toEqual(['//fonts.example.com/f.css']);
    // 同一个 URL 出现两次只报一条
    expect(findRemoteRefs('a https://x.example.com/1 b https://x.example.com/1')).toHaveLength(1);

    expect(findRemoteRefs('<img src="data:image/png;base64,AAA">')).toEqual([]);
    expect(findRemoteRefs('<img src="./local.png"><a href="/x/y">相对路径</a>')).toEqual([]);
    expect(findRemoteRefs('// 这是一行注释\nvar a = 1;')).toEqual([]);
  });

  it('AC-默认值与副行文案', () => {
    const fields = [{ key: 'a', label: '甲', default: '1' }, { key: 'b', label: '乙', default: '' }];

    expect(defaultsOf(fields)).toEqual({ a: '1', b: '' });
    expect(fieldsLabel(2)).toBe('2 个数据字段');
    expect(fieldsLabel(0)).toBe('无数据字段');
  });
});
