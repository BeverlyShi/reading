import type { AppManifest } from './types';
import { NOTES_APP } from './notes/manifest';

/** 内置应用表，顺序即模块库「应用库」里的顺序 */
export const BUILTIN_APPS: readonly AppManifest[] = [NOTES_APP];

export function appById(id: string): AppManifest | undefined {
  return BUILTIN_APPS.find(app => app.id === id);
}

/** 页面 rel → 给人看的页面名：取文件名去掉 .md */
export function pageTitleOf(rel: string): string {
  const name = rel.split('/').pop() ?? rel;
  return name.replace(/\.md$/i, '');
}
