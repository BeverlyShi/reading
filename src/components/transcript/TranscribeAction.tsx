/**
 * TranscribeAction — 音视频「提取文字 / 重新提取」按钮与确认框（页头动作区、文字稿空状态共用）。
 *
 * 点按钮先弹确认：时长（<audio> 读 metadata）、预估费用、服务名；超两小时提示不分说话人；
 * 重新提取多一个「强制重新转写」开关（跳过转写缓存）。没填百炼 Key 换成提示 + 打开 API 设置。
 * 确认后交给 bookStore.runTranscription 后台跑，进度与完成提示都由 store 出。
 */

import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { convertFileSrc, invoke } from '@/platform';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import {
  AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { ApiKeySettingsDialog } from '@/components/ApiKeySettingsDialog';
import { BTN, DIALOG, FOOT, GHOST, SUB, TITLE } from '@/components/topics/TopicDialogs';
import { BTN_SM_GHOST } from '@/components/materials/MaterialActions';
import { cn } from '@/lib/utils';
import { currentUiLanguage } from '@/i18n';
import { isTauri } from '@/services/env';
import { getDashscopeKey } from '@/services/transcriptionService';
import { useBookStore } from '@/stores/bookStore';
import {
  DIARIZATION_MAX_MS,
  TRANSCRIBE_SERVICE_LABEL,
  estimateCostCny,
} from '@reading/core/transcribe';
import type { Book } from '@/types/book';

/** 用一个不挂进页面的 <audio> 读媒体时长（毫秒）；读不到 / 5 秒没回音返回 null */
async function probeDurationMs(path: string): Promise<number | null> {
  if (!isTauri()) return null;
  try { await invoke('allow_media_file', { path }); } catch { /* 授权失败照样试，至多读不到 */ }
  return new Promise(resolve => {
    const el = document.createElement('audio');
    el.preload = 'metadata';
    let settled = false;
    const finish = (v: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      el.onloadedmetadata = null;
      el.onerror = null;
      el.removeAttribute('src');
      resolve(v);
    };
    const timer = setTimeout(() => finish(null), 5000);
    el.onloadedmetadata = () => finish(Number.isFinite(el.duration) && el.duration > 0 ? Math.round(el.duration * 1000) : null);
    el.onerror = () => finish(null);
    el.src = convertFileSrc(path);
  });
}

function formatDuration(ms: number): string {
  const s = Math.round(ms / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
}

export function TranscribeButton({ book, variant = 'header' }: {
  book: Book;
  /** header = 页头动作区的次级按钮；primary = 文字稿空状态里的主按钮 */
  variant?: 'header' | 'primary';
}) {
  const { t } = useTranslation('reader');
  const transcribing = useBookStore(s => s.transcribingIds.has(book.id));
  const [open, setOpen] = useState(false);
  const ready = !!book.transcriptReady;
  const label = transcribing ? t('transcript.transcribing') : ready ? t('transcript.reextract') : t('transcript.extract');

  return (
    <>
      {variant === 'header' ? (
        <Button variant="ghost" className={BTN_SM_GHOST} disabled={transcribing} onClick={() => setOpen(true)}>
          {label}
        </Button>
      ) : (
        <Button disabled={transcribing} onClick={() => setOpen(true)}>{label}</Button>
      )}
      {open && <TranscribeConfirmDialog book={book} onClose={() => setOpen(false)} />}
    </>
  );
}

function TranscribeConfirmDialog({ book, onClose }: { book: Book; onClose: () => void }) {
  const { t } = useTranslation(['reader', 'common']);
  const runTranscription = useBookStore(s => s.runTranscription);
  const ready = !!book.transcriptReady;
  // undefined = 还在读
  const [hasKey, setHasKey] = useState<boolean | undefined>(undefined);
  const [durationMs, setDurationMs] = useState<number | null | undefined>(undefined);
  const [force, setForce] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);

  useEffect(() => {
    if (settingsOpen) return;
    let cancelled = false;
    void getDashscopeKey().catch(() => '').then(k => { if (!cancelled) setHasKey(!!k); });
    return () => { cancelled = true; };
  }, [settingsOpen]);

  useEffect(() => {
    let cancelled = false;
    if (!book.mediaPath) { setDurationMs(null); return; }
    void probeDurationMs(book.mediaPath).then(ms => { if (!cancelled) setDurationMs(ms); });
    return () => { cancelled = true; };
  }, [book.mediaPath]);

  const start = () => {
    onClose();
    void runTranscription(book, { force, durationMs: durationMs ?? null });
  };

  if (settingsOpen) {
    return <ApiKeySettingsDialog open onOpenChange={o => { if (!o) setSettingsOpen(false); }} />;
  }

  const lang = currentUiLanguage();
  const known = typeof durationMs === 'number';

  return (
    <AlertDialog open onOpenChange={o => { if (!o) onClose(); }}>
      <AlertDialogContent className={cn(DIALOG, 'w-[400px] max-w-[calc(100%-2rem)] data-[size=default]:max-w-[calc(100%-2rem)] data-[size=default]:sm:max-w-[400px]')}>
        {hasKey === false ? (
          <>
            <AlertDialogTitle className={TITLE}>{t('transcript.confirm.noKeyTitle')}</AlertDialogTitle>
            <AlertDialogDescription className={SUB}>{t('transcript.confirm.noKeyBody')}</AlertDialogDescription>
            <div className={FOOT}>
              <AlertDialogCancel variant="ghost" className={GHOST}>{t('common:cancel')}</AlertDialogCancel>
              <Button className={BTN} onClick={() => setSettingsOpen(true)}>{t('transcript.confirm.openSettings')}</Button>
            </div>
          </>
        ) : (
          <>
            <AlertDialogTitle className={TITLE}>{ready ? t('transcript.confirm.reTitle') : t('transcript.confirm.title')}</AlertDialogTitle>
            <AlertDialogDescription render={<div />} className={cn(SUB, 'space-y-0.5')}>
              <p className="tabular-nums">
                {known ? t('transcript.confirm.duration', { value: formatDuration(durationMs) }) : t('transcript.confirm.durationUnknown')}
              </p>
              {known && <p className="tabular-nums">{t('transcript.confirm.cost', { amount: estimateCostCny(durationMs).toFixed(1) })}</p>}
              <p>{t('transcript.confirm.service', { name: TRANSCRIBE_SERVICE_LABEL[lang] })}</p>
              {known && durationMs > DIARIZATION_MAX_MS && <p className="text-foreground">{t('transcript.confirm.over2h')}</p>}
            </AlertDialogDescription>
            {ready && (
              <label className="flex items-center justify-between gap-4 px-5 pb-3">
                <span className="space-y-0.5">
                  <span className="block text-xs">{t('transcript.confirm.force')}</span>
                  <span className="block text-[11px] text-muted-foreground">{t('transcript.confirm.forceDesc')}</span>
                </span>
                <Switch size="sm" checked={force} onCheckedChange={setForce} />
              </label>
            )}
            <div className={FOOT}>
              <AlertDialogCancel variant="ghost" className={GHOST}>{t('common:cancel')}</AlertDialogCancel>
              <Button className={BTN} disabled={hasKey === undefined || durationMs === undefined} onClick={start}>
                {t('transcript.confirm.start')}
              </Button>
            </div>
          </>
        )}
      </AlertDialogContent>
    </AlertDialog>
  );
}
