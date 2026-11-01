/**
 * AppModuleView — 页面里的应用查看窗口（appModule 节点）。数据不在页面里：窗口只记应用和项目，
 * 内容由应用的 Embed 从数据库读。删掉这个窗口只是关窗，应用里的数据还在，右侧面板里照样找得到。
 * 可编辑时同其他模块：悬停 / 选中上沿浮出 ModuleToolbar，模块自己的按钮是「在右侧展开」。
 */

import { useEffect } from 'react';
import { NodeViewWrapper, type NodeViewProps } from '@tiptap/react';
import { Blocks, PanelRight } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { ModuleFrame } from '@/components/ui/module-frame';
import { appById } from '@/apps/registry';
import { registerPageApp } from '@/apps/scene';
import { useAppDockStore } from '@/stores/appDockStore';
import { useWikiEditorContext } from '@/components/wiki/wikiEditorContext';
import { ModuleToolbar, moduleWrapperClass, type ModuleLayout } from '@/components/wiki/ModuleToolbar';

export function AppModuleView({ node, editor, selected, updateAttributes, deleteNode }: NodeViewProps) {
  const { t, i18n } = useTranslation('editor');
  const { rel } = useWikiEditorContext();
  const attrs = node.attrs as { app: string; project: string | null; layout: ModuleLayout; width: number };
  const app = appById(attrs.app);
  const lang = i18n.language.startsWith('zh') ? 'zh' : 'en';
  const editable = editor.isEditable;
  const name = app ? app.name[lang] : attrs.app;
  const Icon = app?.icon ?? Blocks;
  // 页面里放着它 = 应用在场，助手能用它的工具（见 apps/scene.ts）
  useEffect(() => registerPageApp(attrs.app, rel), [attrs.app, rel]);

  return (
    <NodeViewWrapper contentEditable={false} className={moduleWrapperClass(editable && selected)}>
      {editable && (
        <ModuleToolbar pinned={selected} layout={attrs.layout} width={attrs.width} onChange={updateAttributes} onDelete={deleteNode}>
          {app && (
            <Button variant="ghost" size="sm" className="h-6 px-2 text-muted-foreground" onClick={() => useAppDockStore.getState().open(app.id)}>
              <PanelRight className="size-3" />{t('apps.openInDock')}
            </Button>
          )}
        </ModuleToolbar>
      )}
      <ModuleFrame icon={<Icon className="size-3" />} title={name}>
        {app
          ? <app.Embed page={rel} project={attrs.project} editable={editable} />
          : <div className="px-1 py-4 text-ui text-muted-foreground">{t('apps.missing', { name: attrs.app })}</div>}
      </ModuleFrame>
    </NodeViewWrapper>
  );
}
