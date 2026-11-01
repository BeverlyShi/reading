/**
 * myComponents — 「我的组件」的命令薄封装。组件存在 wiki 根下的 `.reading/components/`，
 * 读写、版本号、回收站都在主进程（见 packages/core/src/wiki/components.ts）。
 */

import type { ModuleFenceAttrs } from '@reading/core/wikiModuleFence';
import i18n from '@/i18n';
import { invoke } from '@/platform';
import { getWikiRoot } from './wikiService';

export interface StoredComponent {
  id: string;
  /** 组件名（即模块标题） */
  name: string;
  version: number;
  /** 从哪个内置组件改来的，如「时间线 v1」 */
  base?: string;
  /** 全部模块属性（code / html / format / texts / component），不含 state / layout / width */
  attrs: ModuleFenceAttrs;
  mtimeMs: number;
}

export interface SaveComponentInput {
  /** 缺省 = 新建；给已有的 id = 存成新版本 */
  id?: string;
  name: string;
  base?: string;
  attrs: ModuleFenceAttrs;
}

async function requireRoot(): Promise<string> {
  const root = await getWikiRoot();
  if (!root) throw new Error(i18n.t('editor:wikiService.noRoot'));
  return root;
}

/** 全部组件，最近改过的在前；没配 wiki 根时为空 */
export async function listMyComponents(): Promise<StoredComponent[]> {
  const root = await getWikiRoot();
  if (!root) return [];
  return await invoke<StoredComponent[]>('wiki_components_list', { root });
}

export async function saveMyComponent(input: SaveComponentInput): Promise<StoredComponent> {
  return await invoke<StoredComponent>('wiki_component_save', { root: await requireRoot(), input });
}

/** 挪进回收站，可用 restoreMyComponent 撤销 */
export async function deleteMyComponent(id: string): Promise<void> {
  await invoke('wiki_component_delete', { root: await requireRoot(), id });
}

export async function restoreMyComponent(id: string): Promise<void> {
  await invoke('wiki_component_restore', { root: await requireRoot(), id });
}
