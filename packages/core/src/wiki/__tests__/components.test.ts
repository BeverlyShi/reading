/**
 * 我的组件：存进 .reading/components/、版本号递增、删除进回收站可恢复、id 挡住路径穿越。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { parseModuleFence } from '../../wikiModuleFence.js';
import {
  COMPONENTS_DIR,
  COMPONENTS_TRASH_DIR,
  deleteComponent,
  listComponents,
  restoreComponent,
  saveComponent,
  wikiListTree,
} from '../index.js';

const roots: string[] = [];

function tempRoot(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wiki-components-test-'));
  roots.push(root);
  return root;
}

afterEach(() => {
  for (const r of roots.splice(0)) fs.rmSync(r, { recursive: true, force: true });
});

const MODULE = {
  version: 1,
  title: '页面上的标题',
  format: 'react',
  code: 'export default function App() { return <p>hi</p>; }',
  html: '',
  texts: { hint: '提示' },
  state: { n: 1 },
  layout: 'left',
  width: 60,
  id: 'route',
  permissions: ['data'],
};

describe('我的组件', () => {
  it('存 → 列 → 同 id 再存版本 + 1 → 删除后不见 → 恢复回来', async () => {
    const root = tempRoot();
    expect(await listComponents(root)).toEqual([]);

    const saved = await saveComponent(root, { name: '我的时间线', base: '时间线 v1', attrs: MODULE });
    expect(saved).toMatchObject({ name: '我的时间线', version: 1, base: '时间线 v1' });
    expect(saved.id).toMatch(/^[A-Za-z0-9_-]{1,80}$/);

    const file = path.join(root, COMPONENTS_DIR, `${saved.id}.md`);
    const parsed = parseModuleFence(fs.readFileSync(file, 'utf8').trimEnd())!;
    expect(parsed.attrs).toMatchObject({
      title: '我的时间线',
      format: 'react',
      code: MODULE.code,
      texts: { hint: '提示' },
      component: { id: saved.id, version: 1, base: '时间线 v1' },
    });
    expect(parsed.attrs).not.toHaveProperty('state');
    expect(parsed.attrs).not.toHaveProperty('layout');
    expect(parsed.attrs).not.toHaveProperty('width');
    // id 是页面里那一处实例的编号，不进存档；permissions 是组件能力，留着
    expect(parsed.attrs).not.toHaveProperty('id');
    expect(parsed.attrs.permissions).toEqual(['data']);

    const listed = await listComponents(root);
    expect(listed.map(c => c.id)).toEqual([saved.id]);
    expect(listed[0].attrs.code).toBe(MODULE.code);

    const next = await saveComponent(root, { id: saved.id, name: '我的时间线 2', attrs: { ...MODULE, code: 'export default () => null;' } });
    expect(next).toMatchObject({ id: saved.id, version: 2, base: '时间线 v1', name: '我的时间线 2' });
    expect((await listComponents(root))[0].attrs.code).toBe('export default () => null;');

    await deleteComponent(root, saved.id);
    expect(await listComponents(root)).toEqual([]);
    expect(fs.existsSync(path.join(root, COMPONENTS_TRASH_DIR, `${saved.id}.md`))).toBe(true);

    await restoreComponent(root, saved.id);
    expect((await listComponents(root)).map(c => [c.id, c.version])).toEqual([[saved.id, 2]]);
  });

  it('组件目录不进页面树，坏文件跳过', async () => {
    const root = tempRoot();
    await saveComponent(root, { name: 'a', attrs: MODULE });
    fs.writeFileSync(path.join(root, COMPONENTS_DIR, 'broken.md'), '不是围栏');
    expect(await wikiListTree(root)).toEqual([]);
    expect((await listComponents(root)).map(c => c.name)).toEqual(['a']);
  });

  it('id 不合法（路径穿越、超长、空）一律拒绝', async () => {
    const root = tempRoot();
    for (const id of ['../x', 'a/b', '', 'x'.repeat(81), '.hidden']) {
      await expect(saveComponent(root, { id, name: 'n', attrs: MODULE })).rejects.toThrow();
      await expect(deleteComponent(root, id)).rejects.toThrow();
      await expect(restoreComponent(root, id)).rejects.toThrow();
    }
    expect(fs.existsSync(path.join(root, 'x.md'))).toBe(false);
  });

  it('不合法的模块属性与空名字拒绝', async () => {
    const root = tempRoot();
    await expect(saveComponent(root, { name: '', attrs: MODULE })).rejects.toThrow();
    await expect(saveComponent(root, { name: 'n', attrs: { ...MODULE, format: 'vue' } })).rejects.toThrow();
    await expect(saveComponent(root, { name: 'n', attrs: { ...MODULE, color: 'red' } })).rejects.toThrow();
  });
});
