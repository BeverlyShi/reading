import type { Editor } from '@tiptap/react';
import { createAppProject } from '@/services/apps/appData';
import { pageTitleOf } from './registry';
import type { AppManifest } from './types';

/**
 * 把应用的查看窗口插到编辑器光标处。
 * - 这一页已经放满（perPage）：不再插，选中并滚到页面里已有的那个，返回 'existing'。
 * - createsProject 的应用：先建一个项目（名字用页面名），查看窗口指向它。
 */
export async function insertApp(editor: Editor, app: AppManifest, page: string | null): Promise<'inserted' | 'existing'> {
  let count = 0;
  let firstPos: number | null = null;
  editor.state.doc.descendants((node, pos) => {
    if (node.type.name === 'appModule' && node.attrs.app === app.id) {
      count += 1;
      firstPos ??= pos;
    }
  });
  if (app.perPage !== null && count >= app.perPage && firstPos !== null) {
    editor.chain().focus().setNodeSelection(firstPos).scrollIntoView().run();
    return 'existing';
  }
  const project = app.createsProject
    ? (await createAppProject({ appId: app.id, name: page ? pageTitleOf(page) : app.name.zh, page })).id
    : null;
  editor.chain().focus().insertContent([
    { type: 'appModule', attrs: { version: 1, app: app.id, project, layout: 'block', width: 100 } },
    { type: 'paragraph' },
  ]).run();
  return 'inserted';
}
