// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { deleteMaterialFolder, EMPTY_TOPIC_MATERIALS, exceedsFolderDepth, folderDepth, moveTopicMaterials, saveMaterialFolder, validateTopicMaterials, type TopicMaterials } from '../topicMaterials';
import { parseNativeTopic, serializeNativeTopic } from '../nativeTopic';

const tree: TopicMaterials = {
  folders: [{ id: 'a', name: '背景', parentId: null }, { id: 'b', name: '报告', parentId: 'a' }],
  placements: { 'book:1': 'a', 'wiki:sources/report.md': 'b' },
};

describe('主题资料文件夹', () => {
  it('支持多层并拒绝空名、同层同名和跨主题目标', () => {
    const first = saveMaterialFolder(EMPTY_TOPIC_MATERIALS, tree.folders[0]);
    expect(saveMaterialFolder(first, tree.folders[1]).folders).toEqual(tree.folders);
    expect(saveMaterialFolder(tree, { id: 'c', name: '第三层', parentId: 'b' }).folders).toHaveLength(3);
    expect(() => saveMaterialFolder(tree, { id: 'c', name: ' ', parentId: null })).toThrow('名称');
    expect(() => saveMaterialFolder(tree, { id: 'c', name: '背景', parentId: null })).toThrow('同名');
    expect(() => moveTopicMaterials(tree, ['book:1'], 'other-topic-folder')).toThrow('不存在');
  });

  it('两层限制：根下新建、一级下新建可以，二级下不行；带子文件夹的不能挪进别的文件夹', () => {
    const initial = saveMaterialFolder(tree, { id: 'c', name: '目标', parentId: null });
    expect([null, 'a', 'b', 'c', 'missing'].map(id => folderDepth(initial, id))).toEqual([0, 1, 2, 1, 0]);
    expect(exceedsFolderDepth(initial, null, null)).toBe(false);
    expect(exceedsFolderDepth(initial, null, 'a')).toBe(false);
    expect(exceedsFolderDepth(initial, null, 'b')).toBe(true);
    expect(exceedsFolderDepth(initial, 'a', 'c')).toBe(true);
    expect(exceedsFolderDepth(initial, 'c', 'a')).toBe(false);
    expect(exceedsFolderDepth(initial, 'c', 'b')).toBe(true);
    expect(exceedsFolderDepth(initial, 'b', 'c')).toBe(false);
    expect(exceedsFolderDepth(initial, 'b', null)).toBe(false);
  });

  it('移动整棵子树保留后代和资料，拒绝自身、后代及不存在的父目录', () => {
    const initial = saveMaterialFolder(tree, { id: 'c', name: '目标', parentId: null });
    const moved = saveMaterialFolder(initial, { ...tree.folders[0], parentId: 'c' });
    expect(moved.folders[1]).toEqual(tree.folders[1]);
    expect(moved.placements).toEqual(tree.placements);
    expect(initial.folders[0].parentId).toBeNull();
    for (const parentId of ['a', 'b']) {
      expect(() => saveMaterialFolder(initial, { ...tree.folders[0], parentId })).toThrow('自身或子文件夹');
    }
    expect(() => saveMaterialFolder(initial, { ...tree.folders[0], parentId: 'missing' })).toThrow('不存在');
  });

  it('重命名保持身份、位置和顺序；移动到根显式覆盖来源页的书籍位置', () => {
    const renamed = saveMaterialFolder(tree, { ...tree.folders[0], name: '  新名称  ' });
    expect(renamed.folders[0]).toEqual({ ...tree.folders[0], name: '新名称' });
    expect(renamed.placements).toEqual(tree.placements);
    const moved = moveTopicMaterials(tree, ['wiki:sources/report.md'], null);
    expect(moved.placements).toEqual({ 'book:1': 'a', 'wiki:sources/report.md': null });
    expect(tree.placements['wiki:sources/report.md']).toBe('b');
  });

  it('删除任一层时只删除该文件夹，内容与子文件夹上移', () => {
    const removedParent = deleteMaterialFolder(tree, 'a');
    expect(removedParent.folders).toEqual([{ id: 'b', name: '报告', parentId: null }]);
    expect(removedParent.placements).toEqual({ 'book:1': null, 'wiki:sources/report.md': 'b' });
    const removedChild = deleteMaterialFolder(tree, 'b');
    expect(removedChild.placements).toEqual({ 'book:1': 'a', 'wiki:sources/report.md': 'a' });
    expect(() => validateTopicMaterials(removedChild)).not.toThrow();
  });

  it('原生文件往返保留组织信息和正文；旧文件缺省兼容，拒绝循环', () => {
    const native = { format: 'reading-topic' as const, version: 1 as const, head: '---\nbook_ids: [1]\n---\n', doc: { type: 'doc', content: [] }, materials: tree };
    expect(parseNativeTopic(serializeNativeTopic(native))).toEqual(native);
    expect(parseNativeTopic(serializeNativeTopic({ ...native, materials: undefined }))?.materials).toBeUndefined();
    expect(() => parseNativeTopic(serializeNativeTopic({ ...native, materials: { ...tree, folders: [{ id: 'a', name: '循环', parentId: 'a' }] } }))).toThrow('自身或子文件夹');
  });
});
