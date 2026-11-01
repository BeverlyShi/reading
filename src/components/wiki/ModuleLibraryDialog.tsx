import { useEffect, useMemo, useRef, useState } from 'react';
import { Blocks, LayoutGrid, Search, Sparkles, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { cn } from '@/lib/utils';
import { BUILTIN_COMPONENTS, thumbForCode, type ComponentThumb as ThumbKind } from '@/data/moduleComponents';
import { useModuleLibraryStore } from '@/stores/moduleLibraryStore';
import { useAgentStore } from '@/stores/agentStore';
import { deleteMyComponent, listMyComponents, restoreMyComponent, type StoredComponent as MyComponent } from '@/services/wiki/myComponents';
import { ComponentThumb } from './ComponentThumb';
import { BUILTIN_APPS } from '@/apps/registry';
import { insertApp } from '@/apps/insertApp';
import type { AppManifest } from '@/apps/types';
import { useAppDockStore } from '@/stores/appDockStore';

type Source = 'builtin' | 'mine' | 'apps';

/** 卡片：缩略图 + 名字。插入、删除、来源都在卡片上 */
interface Card {
  key: string;
  name: string;
  thumb: ThumbKind | null;
  base?: string;
  keywords: string[];
  attrs: Record<string, unknown>;
  mine?: MyComponent;
}

export function ModuleLibraryDialog() {
  const { t, i18n } = useTranslation('editor');
  const editor = useModuleLibraryStore(s => s.editor);
  const close = useModuleLibraryStore(s => s.close);
  const [source, setSource] = useState<Source>('builtin');
  const [query, setQuery] = useState('');
  // 打开时焦点落在搜索框，不落在左侧目录第一项（否则「组件库」带一圈焦点框，像被选中了）
  const searchRef = useRef<HTMLInputElement>(null);
  const [mine, setMine] = useState<MyComponent[]>([]);
  const lang = i18n.language.startsWith('zh') ? 'zh' : 'en';

  const reloadMine = () => { void listMyComponents().then(setMine).catch(() => setMine([])); };
  useEffect(() => {
    if (!editor) return;
    setQuery('');
    reloadMine();
  }, [editor]);

  const builtinCards = useMemo<Card[]>(() => BUILTIN_COMPONENTS.map(item => ({
    key: item.id,
    name: item.name[lang],
    thumb: item.thumb,
    keywords: [item.name.zh, item.name.en, ...item.keywords],
    attrs: { format: 'react', code: item.code(lang), title: item.name[lang], component: { id: item.id, version: item.version } },
  })), [lang]);
  const mineCards = useMemo<Card[]>(() => mine.map(item => ({
    key: item.id,
    name: item.name,
    thumb: thumbForCode(String(item.attrs.code ?? '')),
    base: item.base,
    keywords: [item.name],
    attrs: { ...item.attrs, title: item.name, component: { id: item.id, version: item.version, ...(item.base ? { base: item.base } : {}) } },
    mine: item,
  })), [mine]);

  const q = query.trim().toLowerCase();
  const cards = source === 'apps' ? [] : (source === 'builtin' ? builtinCards : mineCards)
    .filter(card => !q || card.keywords.some(word => word.toLowerCase().includes(q)));
  const apps = source !== 'apps' ? [] : BUILTIN_APPS
    .filter(app => !q || [app.name.zh, app.name.en, ...app.keywords].some(word => word.toLowerCase().includes(q)));

  const insertAppCard = (app: AppManifest) => {
    if (!editor) return;
    void insertApp(editor, app, useAppDockStore.getState().currentPage);
    close();
  };
  const openAppInDock = (app: AppManifest) => {
    useAppDockStore.getState().open(app.id);
    close();
  };

  const insert = (card: Card) => {
    if (!editor) return;
    editor.chain().focus().insertContent([{ type: 'interactiveModule', attrs: card.attrs }, { type: 'paragraph' }]).run();
    close();
  };

  const remove = (item: MyComponent) => {
    setMine(list => list.filter(entry => entry.id !== item.id));
    deleteMyComponent(item.id).then(() => {
      toast(t('moduleLibrary.deleted', { name: item.name }), {
        action: { label: t('moduleLibrary.undo'), onClick: () => { void restoreMyComponent(item.id).then(reloadMine); } },
      });
    }, () => { toast.error(t('moduleLibrary.deleteFailed')); reloadMine(); });
  };

  const askAssistant = () => {
    close();
    const agent = useAgentStore.getState();
    agent.setPanelOpen(true);
    agent.setDraft(t('moduleLibrary.askDraft'));
  };

  const navItem = (value: Source, label: string) => (
    <button type="button" onClick={() => setSource(value)} aria-current={source === value}
      className={cn('flex h-7 items-center rounded-sm pr-2 pl-7 text-left text-ui text-muted-foreground hover:bg-accent hover:text-foreground',
        source === value && 'bg-accent text-foreground')}>
      {label}
    </button>
  );

  return (
    <Dialog open={!!editor} onOpenChange={open => { if (!open) close(); }}>
      <DialogContent className="flex h-[560px] gap-0 overflow-hidden p-0 sm:max-w-[960px]" showCloseButton initialFocus={searchRef}>
        <DialogTitle className="sr-only">{t('moduleLibrary.title')}</DialogTitle>
        <nav aria-label={t('moduleLibrary.title')} className="flex w-44 shrink-0 flex-col gap-0.5 border-r border-border bg-hover p-2 pt-3">
          <button type="button" onClick={() => setSource('builtin')}
            className="flex h-7 items-center gap-2 rounded-sm px-2 text-left text-ui font-semibold text-foreground hover:bg-accent">
            <Blocks className="size-3.5 text-muted-foreground" />{t('moduleLibrary.components')}
          </button>
          {navItem('builtin', t('moduleLibrary.builtin'))}
          {navItem('mine', t('moduleLibrary.mine'))}
          <button type="button" onClick={() => setSource('apps')} aria-current={source === 'apps'}
            className={cn('mt-2.5 flex h-7 items-center gap-2 rounded-sm px-2 text-left text-ui font-semibold text-foreground hover:bg-accent',
              source === 'apps' && 'bg-accent')}>
            <LayoutGrid className="size-3.5 text-muted-foreground" />{t('moduleLibrary.apps')}
          </button>
        </nav>
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="flex h-13 shrink-0 items-center border-b border-border pr-12 pl-5">
            <label className="flex h-7 w-full max-w-72 items-center gap-1.5 rounded-md border border-input px-2 text-muted-foreground focus-within:border-ring">
              <Search className="size-3" />
              <input ref={searchRef} value={query} onChange={event => setQuery(event.target.value)} aria-label={t('moduleLibrary.search')}
                placeholder={t('moduleLibrary.search')}
                className="min-w-0 flex-1 bg-transparent text-xs text-foreground outline-none placeholder:text-muted-foreground" />
            </label>
          </div>
          <div className="grid flex-1 auto-rows-min grid-cols-4 content-start gap-4 overflow-y-auto p-5">
            {cards.map(card => (
              <div key={card.key} className="group flex flex-col gap-1.5">
                <div className="relative">
                  <button type="button" onClick={() => insert(card)} aria-label={card.name}
                    className="flex h-27 w-full flex-col justify-center overflow-hidden rounded-lg border border-border bg-hover p-3.5 transition-[border-color,box-shadow] group-hover:border-foreground/30 group-hover:shadow-raise focus-visible:border-ring focus-visible:outline-none">
                    <ComponentThumb kind={card.thumb} />
                  </button>
                  {card.base && (
                    <span className="pointer-events-none absolute bottom-1.5 left-1.5 flex h-5 max-w-[calc(100%-12px)] items-center truncate rounded-sm border border-border bg-background px-1.5 text-meta text-muted-foreground opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100">
                      {t('moduleLibrary.basedOn', { base: card.base })}
                    </span>
                  )}
                  {card.mine && (
                    <button type="button" aria-label={t('moduleLibrary.delete')} onClick={() => remove(card.mine!)}
                      className="absolute top-1.5 right-1.5 flex size-6 items-center justify-center rounded-sm border border-border bg-background text-muted-foreground opacity-0 shadow-card transition-opacity hover:bg-accent hover:text-foreground group-focus-within:opacity-100 group-hover:opacity-100">
                      <Trash2 className="size-3" />
                    </button>
                  )}
                </div>
                <span className="truncate text-xs text-foreground">{card.name}</span>
              </div>
            ))}
            {apps.map(app => (
              <div key={app.id} className="group flex flex-col gap-1.5">
                <div className="relative">
                  <div className="flex h-27 w-full flex-col justify-center overflow-hidden rounded-lg border border-border bg-hover p-3.5 transition-[border-color,box-shadow] group-hover:border-foreground/30 group-hover:shadow-raise">
                    <app.Thumb />
                  </div>
                  <div role="toolbar" aria-label={app.name[lang]}
                    className="absolute inset-x-1.5 bottom-1.5 flex h-8 translate-y-1 gap-0.5 rounded-lg border border-border bg-background p-1 opacity-0 shadow-raise transition-[opacity,transform] group-focus-within:translate-y-0 group-focus-within:opacity-100 group-hover:translate-y-0 group-hover:opacity-100">
                    <button type="button" onClick={() => insertAppCard(app)} className="flex flex-1 items-center justify-center rounded-sm px-1 text-xs text-foreground hover:bg-accent">{t('moduleLibrary.insertApp')}</button>
                    <button type="button" onClick={() => openAppInDock(app)} className="flex flex-1 items-center justify-center rounded-sm px-1 text-xs text-foreground hover:bg-accent">{t('apps.openInDock')}</button>
                  </div>
                </div>
                <span className="truncate text-xs text-foreground">{app.name[lang]}</span>
              </div>
            ))}
            {source === 'mine' && !q && (
              <button type="button" onClick={askAssistant}
                className="flex h-27 flex-col items-center justify-center gap-1.5 rounded-lg border border-dashed border-border text-xs text-muted-foreground transition-colors hover:border-foreground/30 hover:text-foreground">
                <Sparkles className="size-4" />{t('moduleLibrary.askAssistant')}
              </button>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
