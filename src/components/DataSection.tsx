/**
 * 设置页「数据」一节（架构 v2 任务 B6）：数据体检结果一行、模型用量一行、从备份恢复。
 *
 * 都是知识库服务的内部操作（经 invoke 的 backup_list / backup_restore / doctor_report / model_usage_by_day，
 * 预加载脚本直接发给服务）。恢复分两步：服务先把当前库备份到「恢复前」、再重启自己并在开库前换库文件；
 * 界面随后整页重新载入（各处缓存的书库、设置都从新库读）。只在桌面版显示。
 */
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { useTranslation } from 'react-i18next';
import { confirmDialog, invoke } from '@/platform';
import { Button } from '@/components/ui/button';
import { isDesktop } from '@/services/env';

type BackupKind = 'manual' | 'daily' | 'pre-migration' | 'pre-restore';

interface BackupEntry {
  kind: BackupKind;
  name: string;
  at: number;
  bytes: number;
}

interface RestoreOutcome {
  ok: boolean;
  at: number;
  kind: BackupKind;
  name: string;
  preRestore: string;
  error?: string;
}

interface DoctorReport {
  at: number;
  issues: number;
}

interface UsageDay {
  day: string;
  calls: number;
  totalTokens: number;
}

/** 本地日期 YYYY-MM-DD，与服务端 model_usage_daily.day 同口径 */
function today(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function useFormatters() {
  const { i18n } = useTranslation();
  const lang = i18n.language?.startsWith('en') ? 'en' : 'zh-CN';
  const when = (ms: number) =>
    new Date(ms).toLocaleString(lang, { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  const size = (bytes: number) => (bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);
  const tokens = (n: number) => new Intl.NumberFormat(lang, { notation: 'compact', maximumFractionDigits: 1 }).format(n);
  return { when, size, tokens };
}

/** 数据体检：上一份报告一行，不弹窗 */
function DoctorRow() {
  const { t } = useTranslation('settings');
  const { when } = useFormatters();
  const [report, setReport] = useState<DoctorReport | null | undefined>(undefined);
  const [running, setRunning] = useState(false);

  useEffect(() => {
    void invoke<DoctorReport | null>('doctor_report', {}).then(setReport, () => setReport(null));
  }, []);

  const runNow = async () => {
    setRunning(true);
    try {
      setReport(await invoke<DoctorReport>('doctor_report', { run: true }));
    } catch {
      toast.error(t('data.doctorFailed'));
    } finally {
      setRunning(false);
    }
  };

  let text: string;
  if (running) text = t('data.doctorRunning');
  else if (report === undefined) text = t('data.doctorLoading');
  else if (report === null) text = t('data.doctorNever');
  else if (report.issues > 0) text = t('data.doctorIssues', { count: report.issues, when: when(report.at) });
  else text = t('data.doctorOk', { when: when(report.at) });

  return (
    <div className="flex items-center justify-between gap-2" data-testid="doctor-row">
      <span className={`text-meta ${report && report.issues > 0 ? 'text-foreground' : 'text-muted-foreground'}`}>{text}</span>
      <Button variant="ghost" size="sm" className="shrink-0" disabled={running} onClick={() => { void runNow(); }}>
        {t('data.doctorRun')}
      </Button>
    </div>
  );
}

/** 模型用量：今天与近 30 天（落在库里，重启不清零） */
function UsageRow() {
  const { t } = useTranslation('settings');
  const { tokens } = useFormatters();
  const [days, setDays] = useState<UsageDay[] | null>(null);

  useEffect(() => {
    void invoke<UsageDay[]>('model_usage_by_day', { days: 30 }).then(setDays, () => setDays([]));
  }, []);

  if (!days) return null;
  const todayRow = days.find(d => d.day === today());
  const month = days.reduce((acc, d) => ({ calls: acc.calls + d.calls, totalTokens: acc.totalTokens + d.totalTokens }), { calls: 0, totalTokens: 0 });
  return (
    <p className="text-meta text-muted-foreground" data-testid="usage-row">
      {t('data.usage', {
        today: tokens(todayRow?.totalTokens ?? 0),
        month: tokens(month.totalTokens),
        calls: month.calls,
      })}
    </p>
  );
}

const KIND_ORDER: BackupKind[] = ['pre-restore', 'manual', 'daily', 'pre-migration'];

/** 从备份恢复：展开列表，选一份，确认后恢复 */
function RestoreRow() {
  const { t } = useTranslation('settings');
  const { when, size } = useFormatters();
  const [open, setOpen] = useState(false);
  const [backups, setBackups] = useState<BackupEntry[] | null>(null);
  const [last, setLast] = useState<RestoreOutcome | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const r = await invoke<{ backups: BackupEntry[]; lastRestore: RestoreOutcome | null }>('backup_list', {});
      setBackups(r.backups);
      // 最近一次恢复的结局只在一天之内显示
      setLast(r.lastRestore && Date.now() - r.lastRestore.at < 24 * 60 * 60 * 1000 ? r.lastRestore : null);
    } catch {
      setBackups([]);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const restore = async (b: BackupEntry) => {
    const ok = await confirmDialog(t('data.restoreConfirm', { when: when(b.at), kind: t(`data.kind.${b.kind}`) }), {
      title: t('data.restoreTitle'),
      okLabel: t('data.restoreOk'),
    });
    if (!ok) return;
    setBusy(true);
    try {
      await invoke('backup_restore', { kind: b.kind, name: b.name });
      toast.success(t('data.restoring'));
      // 服务关库、换库文件、重新起来；整页重新载入，界面各处从新库读
      setTimeout(() => window.location.reload(), 1500);
    } catch (e) {
      setBusy(false);
      toast.error(t('data.restoreFailed', { reason: e instanceof Error ? e.message : String(e) }));
    }
  };

  const sorted = backups
    ? [...backups].sort((a, b) => b.at - a.at || KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind))
    : [];

  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-meta text-muted-foreground">{t('data.restoreHint')}</span>
        <Button variant="outline" size="sm" className="shrink-0" disabled={busy} onClick={() => setOpen(o => !o)}>
          {t('data.restore')}
        </Button>
      </div>
      {last && (
        <p className="text-meta text-muted-foreground" data-testid="last-restore">
          {last.ok ? t('data.lastRestoreOk', { kind: t(`data.kind.${last.kind}`) }) : t('data.lastRestoreFailed', { reason: last.error ?? '' })}
        </p>
      )}
      {open && (
        <div className="max-h-48 overflow-y-auto rounded-md border border-border-soft" data-testid="backup-list">
          {sorted.length === 0 ? (
            <p className="px-3 py-2 text-meta text-muted-foreground">{backups ? t('data.noBackups') : t('data.doctorLoading')}</p>
          ) : (
            sorted.map(b => (
              <div key={`${b.kind}/${b.name}`} className="flex items-center justify-between gap-2 px-3 py-1.5 border-b border-border-soft last:border-b-0">
                <span className="text-meta text-foreground tabular-nums">{when(b.at)}</span>
                <span className="text-meta text-muted-foreground flex-1">{t(`data.kind.${b.kind}`)} · {size(b.bytes)}</span>
                <Button variant="ghost" size="sm" disabled={busy} onClick={() => { void restore(b); }}>
                  {t('data.restoreOne')}
                </Button>
              </div>
            ))
          )}
        </div>
      )}
    </div>
  );
}

export function DataSection() {
  const { t } = useTranslation('settings');
  if (!isDesktop()) return null;
  return (
    <div className="space-y-1.5">
      <p className="text-meta text-foreground">{t('data.heading')}</p>
      <DoctorRow />
      <UsageRow />
      <RestoreRow />
    </div>
  );
}
