import { describe, expect, it } from 'vitest';
import { Editor } from '@tiptap/react';
import { docToMarkdown, markdownToDoc, wikiMarkdownExtensions } from '../markdownRoundtrip';
import { parseNativeTopic, serializeNativeTopic } from '../nativeTopic';
import { validateTopicDoc } from '../topicDocument';
import { isModuleState, MODULE_STATE_LIMIT } from '../interactiveModule';
import { filterSlashItems } from '@/components/wiki/slashMenu';
import { serializeModuleFence } from '@reading/core/wikiModuleFence';

const attrs = { version: 1, title: '交互计数器', html: '<button>按钮</button><script>window.privateCode = 1;</script>', state: { count: 3 }, layout: 'right', width: 45 };

describe('主题交互模块契约', () => {
  it('JSON 保存重开保留源码、状态和布局；Markdown 写成 reading-module 围栏', () => {
    const doc = { type: 'doc', content: [{ type: 'interactiveModule', attrs }] };
    validateTopicDoc(doc);
    const text = serializeNativeTopic({ format: 'reading-topic', version: 1, head: '', doc });
    const saved = parseNativeTopic(text)!;
    expect(saved.doc).toEqual(doc);
    expect(docToMarkdown(doc)).toBe(serializeModuleFence(attrs));
    const editor = new Editor({ extensions: wikiMarkdownExtensions, content: saved.doc });
    expect(editor.getJSON().content?.[0].attrs).toEqual({ ...attrs, format: 'html', code: '', texts: {}, component: null, id: null, permissions: [] });
    editor.destroy();
  });

  it('剪贴板 HTML 保留节点属性并转义源码，不把脚本插入宿主 DOM', () => {
    const editor = new Editor({ extensions: wikiMarkdownExtensions, content: { type: 'doc', content: [{ type: 'interactiveModule', attrs }] } });
    const html = editor.getHTML();
    expect(new DOMParser().parseFromString(html, 'text/html').querySelectorAll('script')).toHaveLength(0);
    const reopened = new Editor({ extensions: wikiMarkdownExtensions, content: html });
    expect(reopened.getJSON().content?.[0].attrs).toEqual({ ...attrs, format: 'html', code: '', texts: {}, component: null, id: null, permissions: [] });
    editor.destroy();
    reopened.destroy();
  });

  it.each([{ version: 2 }, { layout: 'absolute' }, { width: NaN }, { width: 200 }, { state: [] }, { html: 5 }])('拒绝损坏属性 %j', patch => {
    expect(() => validateTopicDoc({ type: 'doc', content: [{ type: 'interactiveModule', attrs: { ...attrs, ...patch } }] })).toThrow('交互模块');
  });

  it('来自组件库的模块：component 随 JSON 与 Markdown 无损往返，手写模块序列化时不带', () => {
    const component = { id: 'timeline', version: 2, base: '时间线 v1' };
    const doc = { type: 'doc', content: [{ type: 'interactiveModule', attrs: { ...attrs, component } }] };
    validateTopicDoc(doc);
    const markdown = docToMarkdown(doc);
    expect(markdown).toContain('"width":45,"component":{"id":"timeline","version":2,"base":"时间线 v1"}');
    expect(markdownToDoc(markdown).content?.[0]).toMatchObject({ type: 'interactiveModule', attrs: { component } });
    expect(docToMarkdown({ type: 'doc', content: [{ type: 'interactiveModule', attrs: { ...attrs, component: null } }] })).not.toContain('component');
  });

  it.each([{ id: '../x', version: 1 }, { id: 'a', version: 0 }, { id: 'a', version: 1.5 }, { id: 'a', version: 1, extra: 1 }, 'timeline'])('拒绝损坏的 component %j', component => {
    expect(() => validateTopicDoc({ type: 'doc', content: [{ type: 'interactiveModule', attrs: { ...attrs, component } }] })).toThrow('组件来源');
  });

  it('状态限制不允许非 JSON 值、循环与超大对象', () => {
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    for (const state of [null, [], { value: undefined }, { value: NaN }, circular, { value: 'a'.repeat(MODULE_STATE_LIMIT) }]) expect(isModuleState(state)).toBe(false);
    expect(isModuleState({ checked: [true, false], nested: { value: null } })).toBe(true);
    expect(isModuleState({ text: '汉'.repeat(30000) })).toBe(false);
  });

  it('独立文字字典保存重开，不接受非文本和超限内容', () => {
    const doc = { type: 'doc', content: [{ type: 'interactiveModule', attrs: { ...attrs, texts: { title: '学习', empty: '' } } }] };
    validateTopicDoc(doc);
    expect(parseNativeTopic(serializeNativeTopic({ format: 'reading-topic', version: 1, head: '', doc }))?.doc).toEqual(doc);
    for (const texts of [[], { title: 2 }, { title: '汉'.repeat(30000) }]) {
      expect(() => validateTopicDoc({ type: 'doc', content: [{ type: 'interactiveModule', attrs: { ...attrs, texts } }] })).toThrow('模块文字');
    }
  });

  it('Markdown 页面的斜杠菜单同样提供交互模块（入口是模块库）', () => {
    expect(filterSlashItems('交互', 'wiki').map(item => item.id)).toEqual(['moduleLibrary']);
    expect(filterSlashItems('交互', 'output').map(item => item.id)).toEqual(['moduleLibrary']);
  });
});
