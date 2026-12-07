/**
 * TopicIntroDialog — 工作台首页的「主题介绍」编辑框（订阅信息速递 · 批 0）。
 *
 * 编辑的是 wiki 根的「主题介绍.md」（格式与同步规则见 services/topics/topicIntro）：打开时现读，
 * 文件还没有就预填开头说明；保存整篇写回。新建 / 改名 / 删除主题会自动改这份文件，这里是用户自己改简介的地方。
 * 行里的状态括号被改了，保存后同步到主题页页头（topicIntroSync.syncStatusesFromIntro）。
 */

import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { BTN, DIALOG, FOOT, GHOST, SUB, TITLE } from '@/components/topics/TopicDialogs';
import { readTopicIntro, saveTopicIntro, TOPIC_INTRO_HEADER } from '@/services/topics/topicIntro';
import { syncStatusesFromIntro } from '@/services/topics/topicIntroSync';
import { commitWiki } from '@/services/wiki/wikiService';
import { useWikiIndexStore } from '@/stores/wikiIndexStore';
import { useWikiStore } from '@/stores/wikiStore';
import { useTranslation } from 'react-i18next';
import { useLatest } from '@/hooks/useLatest';

export function TopicIntroDialog({ root, open, onOpenChange }: {
  root: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {open && <TopicIntroBody root={root} onClose={() => onOpenChange(false)} />}
    </Dialog>
  );
}

/** 保存后：行里改了的状态同步到主题页页头，刷新索引、通知开着的页重读。失败只记日志 */
async function syncIntroStatuses(root: string): Promise<void> {
  try {
    const changed = await syncStatusesFromIntro(root, useWikiIndexStore.getState().index);
    if (!changed.length) return;
    // i18n-exception: git 提交信息是数据
    await commitWiki(root, undefined, 'wiki: 按主题介绍改研究状态').catch(() => {});
    await useWikiIndexStore.getState().refresh();
    for (const rel of changed) useWikiStore.getState().noteExternalWrite(rel);
  } catch (e) {
    console.warn('[TopicIntroDialog] failed to sync topic statuses, skipped:', e);
  }
}

function TopicIntroBody({ root, onClose }: { root: string; onClose: () => void }) {
  /** null = 还在读 */
  const { t } = useTranslation('workbench');
  const [loaded, setLoaded] = useState<string | null>(null);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  // 读盘只按根跑一次：onClose 是调用方的内联函数，每次重渲染都变，不能进依赖
  const closeRef = useLatest(onClose);

  useEffect(() => {
    let alive = true;
    readTopicIntro(root)
      .then(disk => {
        if (!alive) return;
        const initial = disk ?? TOPIC_INTRO_HEADER;
        setLoaded(initial);
        setText(initial);
      })
      .catch(e => {
        if (!alive) return;
        toast.error(e instanceof Error ? t('topicIntro.loadFailedWith', { message: e.message }) : t('topicIntro.loadFailed'));
        closeRef.current();
      });
    return () => { alive = false; };
  }, [root]);

  const save = async () => {
    if (loaded === null || busy) return;
    if (text === loaded) { onClose(); return; }
    setBusy(true);
    try {
      await saveTopicIntro(root, text);
      onClose();
      void syncIntroStatuses(root);
    } catch (e) {
      toast.error(e instanceof Error ? t('topicIntro.saveFailedWith', { message: e.message }) : t('todo.saveFailed'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <DialogContent showCloseButton={false} className={cn(DIALOG, 'w-[560px] max-w-[calc(100%-2rem)]')}>
      <DialogTitle className={TITLE}>{t('topicIntro.title')}</DialogTitle>
      <DialogDescription className={SUB}>
        {t('topicIntro.description')}
      </DialogDescription>
      <div className="px-5 pb-3.5">
        <textarea
          aria-label={t('topicIntro.title')}
          value={text}
          disabled={loaded === null}
          onChange={event => setText(event.target.value)}
          onKeyDown={event => {
            if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) { event.preventDefault(); void save(); }
          }}
          className="block h-[320px] w-full resize-none rounded-lg border border-border bg-background px-3 py-2.5 text-xs leading-prose text-foreground outline-none placeholder:text-muted-foreground"
        />
      </div>
      <div className={FOOT}>
        <Button variant="ghost" className={GHOST} onClick={onClose}>{t('cancel')}</Button>
        <Button className={BTN} disabled={loaded === null || busy} onClick={() => void save()}>{t('save')}</Button>
      </div>
    </DialogContent>
  );
}
