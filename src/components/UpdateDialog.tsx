import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { openUrl, type AppUpdate as Update } from '@/platform';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Progress } from '@/components/ui/progress';
import { downloadAndInstall, relaunchApp } from '@/services/updater';

interface UpdateDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** 待安装的新版本；为空时不渲染内容（关闭动画期间会短暂为空） */
  update: Update | null;
  /** 用户选了「稍后」：本次会话不再提示 */
  onPostpone?: () => void;
}

type Phase = 'idle' | 'downloading' | 'installed' | 'error';

function formatMB(bytes: number): string {
  return (bytes / 1024 / 1024).toFixed(1);
}

/**
 * 发现新版本后的更新弹窗：下载 → 安装 → 重启。
 * 下载中不许关窗（安装包写到一半退出没意义），装完只留「重启完成更新」。
 * 这台机器上不能自动装（update.manualDownloadUrl 有值）时只给「去下载」，打开下载地址。
 */
export function UpdateDialog({ open, onOpenChange, update, onPostpone }: UpdateDialogProps) {
  const { t } = useTranslation('app');
  const [phase, setPhase] = useState<Phase>('idle');
  const [downloaded, setDownloaded] = useState(0);
  const [total, setTotal] = useState(0);
  const [errorMessage, setErrorMessage] = useState('');

  // 换了一个版本（或重新打开）就回到初始态
  useEffect(() => {
    if (!open) return;
    setPhase('idle');
    setDownloaded(0);
    setTotal(0);
    setErrorMessage('');
  }, [open, update?.version]);

  const handleInstall = async () => {
    if (!update) return;
    setPhase('downloading');
    setErrorMessage('');
    try {
      await downloadAndInstall(update, (done, size) => {
        setDownloaded(done);
        setTotal(size);
      });
      setPhase('installed');
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err));
      setPhase('error');
    }
  };

  const handleRelaunch = async () => {
    try {
      await relaunchApp();
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err));
      setPhase('error');
    }
  };

  const manualUrl = update?.manualDownloadUrl;

  const handleManualDownload = async () => {
    if (!manualUrl) return;
    try {
      await openUrl(manualUrl);
      onOpenChange(false);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err));
      setPhase('error');
    }
  };

  const percent = total > 0 ? Math.min(100, Math.round((downloaded / total) * 100)) : null;

  return (
    <Dialog
      open={open}
      onOpenChange={next => {
        // 下载中不给关：关掉窗口进度就没人看着了
        if (!next && phase === 'downloading') return;
        onOpenChange(next);
      }}
    >
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t('update.title', { version: update?.version ?? '' })}</DialogTitle>
          <DialogDescription>
            {update?.body?.trim()
              ? update.body
              : manualUrl ? t('update.manualHint') : t('update.defaultBody')}
          </DialogDescription>
        </DialogHeader>

        {manualUrl && update?.body?.trim() && (
          <p className="text-[11px] text-muted-foreground">{t('update.manualHint')}</p>
        )}

        {phase === 'downloading' && (
          <div className="space-y-2">
            <Progress value={percent} />
            <p className="text-[11px] text-muted-foreground tabular-nums">
              {total > 0
                ? t('update.downloadingProgress', { downloaded: formatMB(downloaded), total: formatMB(total) })
                : t('update.downloadingBytes', { downloaded: formatMB(downloaded) })}
            </p>
          </div>
        )}

        {phase === 'installed' && (
          <p className="text-[11px] text-muted-foreground">{t('update.installed')}</p>
        )}

        {phase === 'error' && (
          <p className="text-[11px] text-destructive">{t('update.failed', { message: errorMessage || t('update.unknownError') })}</p>
        )}

        <DialogFooter>
          {phase === 'installed' ? (
            <Button onClick={() => void handleRelaunch()}>{t('update.relaunch')}</Button>
          ) : (
            <>
              <Button
                variant="outline"
                disabled={phase === 'downloading'}
                onClick={() => {
                  onPostpone?.();
                  onOpenChange(false);
                }}
              >
                {t('update.later')}
              </Button>
              {manualUrl ? (
                <Button onClick={() => void handleManualDownload()}>{t('update.goDownload')}</Button>
              ) : (
                <Button disabled={phase === 'downloading' || !update} onClick={() => void handleInstall()}>
                  {phase === 'downloading' ? t('update.downloading') : phase === 'error' ? t('update.retry') : t('update.installNow')}
                </Button>
              )}
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
