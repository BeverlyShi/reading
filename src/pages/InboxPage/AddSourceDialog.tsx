/**
 * AddSourceDialog — 「添加来源」弹窗（批六）。
 *
 * 管理面板的主角是那张源列表，加源是偶尔为之的事，所以三条入口（粘贴地址、OPML、RSSHub 实例）
 * 收进这一枚弹窗，不再常驻挤占列表上方。RSSHub 实例是「设一次管很久」的东西，收进「高级选项」，
 * 只有当前值不是默认实例时才默认展开——说明用户动过它，多半还想看见。
 *
 * 成功即关窗（源已经躺在列表里，不必再确认一次）；失败留在窗里，地址还在框中好改，
 * 原因就写在输入框底下——toast 一闪而过，改地址时人已经看不见它了。
 *
 * 在某个订阅主题页里打开时带上 folderId：新源（及 OPML 里没带分组的源）直接放进这个主题。
 */
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronDown, FileUp, Loader2, Rss } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import {
  Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Separator } from '@/components/ui/separator';
import { useInboxStore } from '@/stores/inboxStore';
import { importOpml } from '@/services/feed/opml';
import { DEFAULT_RSSHUB_INSTANCE, getRssHubInstance, setRssHubInstance } from '@/services/feed/rsshub';
import { isTauri } from '@/services/env';

/**
 * RSSHub 实例设置：库里存的是 rsshub:// 路由，换实例只改这一行，订阅源一条都不用动。
 * 值落 localStorage（见 services/feed/rsshub.ts），所以这里只管草稿与保存。
 */
function RssHubInstanceSetting() {
  const { t } = useTranslation('feeds');
  const [draft, setDraft] = useState(() => getRssHubInstance());

  const save = () => {
    setDraft(setRssHubInstance(draft));
    toast.success(t('addSource.saved'));
  };

  return (
    <div className="space-y-2">
      <label className="text-[11px] text-muted-foreground">{t('addSource.rssHubInstance')}</label>
      <div className="flex gap-2">
        <Input
          value={draft}
          onChange={e => setDraft(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter') save(); }}
          placeholder={DEFAULT_RSSHUB_INSTANCE}
          aria-label={t('addSource.rssHubInstance')}
          className="h-8 bg-background"
        />
        <Button variant="outline" className="shrink-0" onClick={save}>{t('addSource.save')}</Button>
      </div>
      <p className="text-[11px] text-muted-foreground">
        {t('addSource.rssHubHint')}
      </p>
    </div>
  );
}

export function AddSourceDialog({ open, onOpenChange, folderId = null }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** 新源放进哪个主题；null（缺省）= 未分类 */
  folderId?: string | null;
}) {
  const { t } = useTranslation('feeds');
  const addFeed = useInboxStore(s => s.addFeed);
  const importFeeds = useInboxStore(s => s.importFeeds);

  const [draftUrl, setDraftUrl] = useState('');
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState('');
  const [advanced, setAdvanced] = useState(() => getRssHubInstance() !== DEFAULT_RSSHUB_INSTANCE);

  const add = async () => {
    const url = draftUrl.trim();
    if (!url || adding) return;
    setAdding(true);
    setError('');
    try {
      const feed = await addFeed(url, folderId);
      setDraftUrl('');
      toast.success(t('addSource.subscribed', { title: feed.title }));
      onOpenChange(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : t('addSource.subscribeFailed'));
    } finally {
      setAdding(false);
    }
  };

  // OPML 导入：读文件 → 拍平成源清单 → 逐条登记（重复的跳过）→ 拉一轮
  const importFromFile = async () => {
    if (!isTauri()) return;
    try {
      const { open: openFile } = await import('@tauri-apps/plugin-dialog');
      const picked = await openFile({ multiple: false, filters: [{ name: 'OPML', extensions: ['opml', 'xml'] }] });
      if (!picked || Array.isArray(picked)) return;
      const { readFile } = await import('@tauri-apps/plugin-fs');
      const text = new TextDecoder().decode(await readFile(picked));
      const parsed = importOpml(text);
      if (!parsed.length) { toast.error(t('addSource.opmlEmpty')); return; }
      const added = (await importFeeds(parsed, folderId)).length;
      toast.success(added ? t('addSource.imported', { count: added }) : t('addSource.allSubscribed'));
      onOpenChange(false);
    } catch (e) {
      toast.error(e instanceof Error ? t('addSource.importFailedWithReason', { reason: e.message }) : t('addSource.importFailed'));
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[520px]">
        <DialogHeader>
          <DialogTitle>{t('addSource.title')}</DialogTitle>
          <DialogDescription>
            {t('addSource.description')}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-5">
          <div className="space-y-2">
            <label className="text-[11px] text-muted-foreground">{t('addSource.pasteLabel')}</label>
            <div className="flex gap-2">
              <div className="relative flex-1">
                <Rss className="pointer-events-none absolute top-1/2 left-3 size-3.5 -translate-y-1/2 text-muted-foreground" />
                <Input
                  value={draftUrl}
                  onChange={e => { setDraftUrl(e.target.value); if (error) setError(''); }}
                  onKeyDown={e => { if (e.key === 'Enter') void add(); }}
                  placeholder={t('addSource.pastePlaceholder')}
                  aria-label={t('addSource.pasteAria')}
                  className="h-8 bg-background pl-9"
                />
              </div>
              <Button className="shrink-0" disabled={adding || !draftUrl.trim()} onClick={() => void add()}>
                {adding && <Loader2 className="animate-spin" />}
                {adding ? t('addSource.adding') : t('addSource.add')}
              </Button>
            </div>
            {error && <p className="text-[11px] text-destructive">{error}</p>}
          </div>

          <Separator />

          <div className="space-y-2">
            <label className="text-[11px] text-muted-foreground">{t('addSource.importOpml')}</label>
            <div>
              <Button variant="outline" onClick={() => void importFromFile()}>
                <FileUp />
                {t('addSource.chooseOpml')}
              </Button>
            </div>
            <p className="text-[11px] text-muted-foreground">
              {t('addSource.opmlHint')}
            </p>
          </div>

          <Separator />

          <Collapsible open={advanced} onOpenChange={setAdvanced}>
            <CollapsibleTrigger className="group flex items-center gap-1 text-xs text-muted-foreground transition-colors hover:text-foreground">
              {t('addSource.advanced')}
              <ChevronDown className="size-3 transition-transform group-aria-expanded:rotate-180" />
            </CollapsibleTrigger>
            <CollapsibleContent className="pt-3">
              <RssHubInstanceSetting />
            </CollapsibleContent>
          </Collapsible>
        </div>
      </DialogContent>
    </Dialog>
  );
}
