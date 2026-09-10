/**
 * AddSourceDialog — 「添加来源」弹窗（批六）。
 *
 * 管理面板的主角是那张源列表，加源是偶尔为之的事，所以三条入口（粘贴地址、OPML、RSSHub 实例）
 * 收进这一枚弹窗，不再常驻挤占列表上方。
 *
 * 成功即关窗（源已经躺在列表里，不必再确认一次）；失败留在窗里，地址还在框中好改。
 */
import { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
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
  const [draft, setDraft] = useState(() => getRssHubInstance());

  const save = () => {
    setDraft(setRssHubInstance(draft));
    toast.success('已保存');
  };

  return (
    <div>
      <p className="mb-1.5 text-xs font-medium text-muted-foreground">RSSHub 实例</p>
      <div className="flex gap-2">
        <Input
          value={draft}
          onChange={e => setDraft(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter') save(); }}
          placeholder={DEFAULT_RSSHUB_INSTANCE}
          aria-label="RSSHub 实例"
          className="h-9 bg-background"
        />
        <Button variant="outline" className="shrink-0" onClick={save}>保存</Button>
      </div>
      <p className="mt-1.5 text-xs text-muted-foreground">
        rsshub:// 开头的订阅会通过这个实例拉取。公共实例限流较严，部分路由需要自建实例。
      </p>
    </div>
  );
}

export function AddSourceDialog({ open, onOpenChange }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const addFeed = useInboxStore(s => s.addFeed);
  const importFeeds = useInboxStore(s => s.importFeeds);

  const [draftUrl, setDraftUrl] = useState('');
  const [adding, setAdding] = useState(false);

  const add = async () => {
    const url = draftUrl.trim();
    if (!url || adding) return;
    setAdding(true);
    try {
      const feed = await addFeed(url);
      setDraftUrl('');
      toast.success(`已订阅《${feed.title}》`);
      onOpenChange(false);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '订阅失败，请重试');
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
      if (!parsed.length) { toast.error('这份 OPML 里没有订阅源'); return; }
      const added = await importFeeds(parsed);
      toast.success(added ? `已导入 ${added} 个订阅源` : '这些订阅源都已经订过了');
      onOpenChange(false);
    } catch (error) {
      toast.error(error instanceof Error ? `导入失败：${error.message}` : '导入失败');
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[520px]">
        <DialogHeader>
          <DialogTitle>添加来源</DialogTitle>
          <DialogDescription>
            贴一个网站首页或 feed 地址就行，下面那个框会自己找到订阅地址。
          </DialogDescription>
        </DialogHeader>

        <div>
          <p className="mb-1.5 text-xs font-medium text-muted-foreground">粘贴地址</p>
          <div className="flex gap-2">
            <Input
              value={draftUrl}
              onChange={e => setDraftUrl(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter') void add(); }}
              placeholder="粘贴网址、feed 地址或 rsshub:// 路由"
              aria-label="添加订阅源"
              className="h-9 bg-background"
            />
            <Button className="shrink-0" disabled={adding || !draftUrl.trim()} onClick={() => void add()}>
              {adding ? '添加中…' : '添加'}
            </Button>
          </div>
        </div>

        <Separator />

        <div>
          <p className="mb-1.5 text-xs font-medium text-muted-foreground">导入 OPML</p>
          <Button variant="outline" onClick={() => void importFromFile()}>选择 OPML 文件</Button>
          <p className="mt-1.5 text-xs text-muted-foreground">
            从别的阅读器搬家用它，已经订过的会自动跳过。
          </p>
        </div>

        <Separator />

        <RssHubInstanceSetting />
      </DialogContent>
    </Dialog>
  );
}
