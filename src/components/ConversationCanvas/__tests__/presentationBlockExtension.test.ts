import { describe, expect, it } from 'vitest';
import { Editor, type JSONContent } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import TaskList from '@tiptap/extension-task-list';
import TaskItem from '@tiptap/extension-task-item';
import Table from '@tiptap/extension-table';
import TableRow from '@tiptap/extension-table-row';
import TableCell from '@tiptap/extension-table-cell';
import TableHeader from '@tiptap/extension-table-header';
import { createCompBlockExtension } from '../CompBlockNode';
import { PresentationBlockMetadata } from '../presentationBlockExtension';

const generatedAttrs = (id: string) => ({
  presentationBlockId: id,
  presentationBlockKey: `key-${id}`,
  outlineNodeIds: [`outline-${id}`],
});

const generatedDoc: JSONContent = {
  type: 'doc',
  content: [
    { type: 'paragraph', attrs: generatedAttrs('p'), content: [{ type: 'text', text: '正文' }] },
    { type: 'heading', attrs: { ...generatedAttrs('h'), level: 2 }, content: [{ type: 'text', text: '小节' }] },
    { type: 'bulletList', attrs: generatedAttrs('ul'), content: [{ type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: '一' }] }] }] },
    { type: 'orderedList', attrs: { ...generatedAttrs('ol'), start: 1 }, content: [{ type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: '二' }] }] }] },
    { type: 'taskList', attrs: generatedAttrs('tasks'), content: [{ type: 'taskItem', attrs: { checked: false }, content: [{ type: 'paragraph', content: [{ type: 'text', text: '待办' }] }] }] },
    { type: 'blockquote', attrs: generatedAttrs('quote'), content: [{ type: 'paragraph', content: [{ type: 'text', text: '引用' }] }] },
    { type: 'table', attrs: generatedAttrs('table'), content: [{ type: 'tableRow', content: [{ type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: '单元格' }] }] }] }] },
    { type: 'horizontalRule', attrs: generatedAttrs('rule') },
    {
      type: 'compBlock',
      attrs: {
        ...generatedAttrs('component'),
        presentationComponentId: 'metric-card',
        presentationComponentVersion: 2,
        compName: '指标卡',
        height: 180,
        fields: [],
        body: '<div></div>',
        data: { series: [{ label: 'A', values: [1, 2] }], options: { stacked: true } },
      },
    },
  ],
};

function editor(content?: JSONContent | string) {
  return new Editor({
    extensions: [
      StarterKit.configure({ heading: { levels: [2, 3] } }),
      TaskList,
      TaskItem.configure({ nested: false }),
      Table.configure({ resizable: false }),
      TableRow,
      TableHeader,
      TableCell,
      PresentationBlockMetadata,
      createCompBlockExtension({ current: null }),
    ],
    content,
  });
}

describe('presentation block 元数据', () => {
  it('生成块的稳定 id 与来源元数据经 JSON 编辑后不丢', () => {
    const instance = editor(generatedDoc);
    instance.commands.insertContentAt(2, '补');

    const blocks = instance.getJSON().content ?? [];
    expect(blocks.map(block => block.attrs?.presentationBlockId)).toEqual([
      'p', 'h', 'ul', 'ol', 'tasks', 'quote', 'table', 'rule', 'component',
    ]);
    expect(blocks[0].attrs).toMatchObject({
      presentationBlockKey: 'key-p',
      outlineNodeIds: ['outline-p'],
    });
    instance.destroy();
  });

  it('HTML 往返保留生成块 id 与嵌套组件 JSON', () => {
    const first = editor(generatedDoc);
    const second = editor(first.getHTML());
    const component = (second.getJSON().content ?? []).find(block => block.type === 'compBlock')!;

    expect(component.attrs).toMatchObject({
      presentationBlockId: 'component',
      presentationBlockKey: 'key-component',
      outlineNodeIds: ['outline-component'],
      presentationComponentId: 'metric-card',
      presentationComponentVersion: 2,
      data: { series: [{ label: 'A', values: [1, 2] }], options: { stacked: true } },
    });
    first.destroy();
    second.destroy();
  });

  it('用户新建块不会被自动分配 presentationBlockId', () => {
    const instance = editor('<p>用户正文</p><h2>用户标题</h2><ul><li><p>用户列表</p></li></ul>');

    (instance.getJSON().content ?? []).forEach(block => {
      expect(block.attrs?.presentationBlockId ?? null).toBeNull();
    });
    instance.destroy();
  });

  it('splitBlock 保留原块身份，但新块不会继承任何 presentation 元数据', () => {
    const instance = editor({
      type: 'doc',
      content: [
        { type: 'paragraph', attrs: generatedAttrs('split'), content: [{ type: 'text', text: '前后' }] },
      ],
    });

    instance.commands.setTextSelection(instance.state.doc.content.size - 1);
    expect(instance.commands.splitBlock()).toBe(true);

    const blocks = instance.getJSON().content ?? [];
    expect(blocks).toHaveLength(2);
    expect(blocks[0].attrs).toMatchObject(generatedAttrs('split'));
    expect(blocks[1].attrs).toMatchObject({
      presentationBlockId: null,
      presentationBlockKey: null,
      outlineNodeIds: null,
    });
    instance.destroy();
  });

  it('所有块身份与组件资产属性都声明为 split 后不继承', () => {
    const instance = editor(generatedDoc);
    const managed = new Set([
      'presentationBlockId',
      'presentationBlockKey',
      'outlineNodeIds',
      'presentationComponentId',
      'presentationComponentVersion',
    ]);
    const componentAttributes = instance.extensionManager.attributes
      .filter(attribute => attribute.type === 'compBlock' && managed.has(attribute.name));

    expect(componentAttributes.map(attribute => attribute.name).sort()).toEqual([...managed].sort());
    expect(componentAttributes.every(attribute => attribute.attribute.keepOnSplit === false)).toBe(true);
    instance.destroy();
  });
});
