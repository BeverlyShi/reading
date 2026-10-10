import { afterEach, describe, expect, it, vi } from 'vitest';
import i18n from '@/i18n';
import { createModuleRuntime } from '../interactiveModuleRuntime';
import { sandboxTexts } from '../ModuleEditableText';
import { localizeMissingBooks } from '../useRelationMap';
import { buildRelationMap } from '@/services/wiki/relationMap';
import type { RelationMap } from '@/services/wiki/relationMapTypes';

vi.mock('@/services/bookService', () => ({ getBookDigests: vi.fn(async () => []) }));
vi.mock('@/stores/bookStore', () => ({ useBookStore: vi.fn() }));

afterEach(() => {
  vi.unstubAllGlobals();
  document.head.innerHTML = '';
});

function bootLang(): string | undefined {
  const blobs: string[][] = [];
  vi.stubGlobal('Blob', class { constructor(parts: string[]) { blobs.push(parts); } });
  vi.stubGlobal('URL', class extends URL {
    static createObjectURL = () => 'blob:test';
    static revokeObjectURL = () => {};
  });
  createModuleRuntime('<p>x</p>', 'token', {}).dispose();
  const doc = new DOMParser().parseFromString(blobs[blobs.length - 1].join(''), 'text/html');
  return doc.head.querySelector<HTMLScriptElement>('script[data-token]')?.dataset.lang;
}

describe('交互模块沙箱的界面语言', () => {
  it('宿主把当前界面语言写进启动脚本的 data-lang', async () => {
    expect(bootLang()).toBe('zh');
    await i18n.changeLanguage('en');
    expect(bootLang()).toBe('en');
  });

  it('沙箱按 data-lang 取对照表，缺省中文', () => {
    expect(sandboxTexts().saveFailed).toBe('文字保存失败');
    const boot = document.createElement('script');
    boot.dataset.token = 't';
    boot.dataset.lang = 'en';
    document.head.append(boot);
    expect(sandboxTexts().editLabel).toBe('Edit text');
    expect(sandboxTexts().missingModule('x')).toContain('Dependency not available: x');
  });
});

describe('地图上书库已没有的书', () => {
  const index = {
    byRel: new Map([['excerpts/a.md', {
      rel: 'excerpts/a.md', type: 'excerpt', title: 'a', summary: '', bookId: 'gone', linkNames: [],
      relations: { parent: [], children: [], related: [], dependsOn: [], conflictsWith: [] },
    }]]),
  } as unknown as Parameters<typeof buildRelationMap>[0];

  it('relationMap 本身保持中文口径（MCP 共用），界面层按语言换显示名', async () => {
    const graph = buildRelationMap(index, []);
    const raw = graph.nodes.find(node => node.id === 'book:gone')!;
    expect(raw.title).toBe('原书已不可用（gone）');
    expect(localizeMissingBooks(graph).nodes.find(node => node.id === 'book:gone')!.title).toBe('原书已不可用（gone）');
    await i18n.changeLanguage('en');
    const shown = localizeMissingBooks(graph).nodes.find(node => node.id === 'book:gone')!;
    expect(shown.title).toBe('Book no longer available (gone)');
    expect(shown.summary).toContain('no longer in your library');
    expect(raw.title).toBe('原书已不可用（gone）');
  });

  it('没有缺书时原样返回', () => {
    const graph: RelationMap = { nodes: [], edges: [] };
    expect(localizeMissingBooks(graph)).toBe(graph);
  });
});
