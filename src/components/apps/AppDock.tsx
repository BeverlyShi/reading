import { X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { appById } from '@/apps/registry';
import { cn } from '@/lib/utils';
import { useAppDockStore } from '@/stores/appDockStore';

/**
 * 右侧应用面板：只放应用，一个应用一个标签页（助手仍是右下角悬浮球，不进这里）。
 * 和主内容区并排，不盖住页面；没开任何应用时整列不占位。
 */
export function AppDock() {
  const { t, i18n } = useTranslation('editor');
  const currentPage = useAppDockStore(s => s.currentPage);
  const tabs = useAppDockStore(s => s.tabs);
  const active = useAppDockStore(s => s.active);
  const activate = useAppDockStore(s => s.activate);
  const close = useAppDockStore(s => s.close);
  const lang = i18n.language.startsWith('zh') ? 'zh' : 'en';
  const apps = tabs.map(appById).filter(app => !!app);
  const current = apps.find(app => app.id === active) ?? apps[0];
  if (!current) return null;
  const Panel = current.Panel;

  return (
    <aside aria-label={t('apps.dock')} className="flex h-svh w-95 shrink-0 flex-col border-l border-border bg-background">
      <div role="tablist" data-tauri-drag-region="deep" className="flex h-12 shrink-0 items-end gap-0.5 border-b border-border px-2">
        {apps.map(app => {
          const on = app.id === current.id;
          const Icon = app.icon;
          return (
            <div key={app.id} role="tab" aria-selected={on}
              className={cn('group/tab mb-1.5 flex h-7 items-center gap-1 rounded-md pr-1 pl-2 text-xs',
                on ? 'bg-accent text-foreground' : 'text-muted-foreground hover:bg-hover hover:text-foreground')}>
              <button type="button" className="flex items-center gap-1.5" onClick={() => activate(app.id)}>
                <Icon className="size-3" />{app.name[lang]}
              </button>
              <button type="button" aria-label={t('apps.closeTab', { name: app.name[lang] })}
                className="flex size-4 items-center justify-center rounded-xs text-muted-foreground hover:bg-background hover:text-foreground"
                onClick={() => close(app.id)}>
                <X className="size-2.5" />
              </button>
            </div>
          );
        })}
      </div>
      <Panel currentPage={currentPage} />
    </aside>
  );
}
