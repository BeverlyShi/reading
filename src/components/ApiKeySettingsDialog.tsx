import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { useTranslation } from 'react-i18next';
import { invoke, openUrl } from '@/platform';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { ConnectClaudeSection } from '@/components/ConnectClaudeSection';
import { ExtensionImportSection } from '@/components/ExtensionImportSection';
import { DataSection } from '@/components/DataSection';
import { getApiKey } from '@/services/translationService';
import { getSiliconflowKey, saveSiliconflowKey } from '@/services/siliconflowKey';
import { getDashscopeKey, saveDashscopeKey } from '@/services/transcriptionService';
import { getTranscribeCleanup, setTranscribeCleanup } from '@/services/transcribePrefs';
import { getKeychainKey, saveKeychainKey } from '@/services/apiKeyStore';
import { useTranslationStore } from '@/stores/translationStore';
import { useUpdateStore } from '@/stores/updateStore';
import { checkForUpdateResult, getAppVersion } from '@/services/updater';
import { flushDiag } from '@/services/diagSink';
import { isDesktop } from '@/services/env';

interface ApiKeySettingsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/** 一把 Key 的字段：标题 + 管哪些功能 + 必填/可选 + 去哪儿领 */
function KeyField({
  id,
  label,
  desc,
  required,
  applyUrl,
  placeholder,
  value,
  onChange,
}: {
  id: string;
  label: string;
  desc: string;
  required: boolean;
  applyUrl: string;
  placeholder: string;
  value: string;
  onChange: (v: string) => void;
}) {
  const { t } = useTranslation(['settings', 'common']);
  return (
    <div className="space-y-1.5">
      <div className="flex items-baseline justify-between gap-2">
        <label className="text-meta text-foreground" htmlFor={id}>
          {label}
          <span className="ml-1.5 text-tiny font-normal text-muted-foreground">
            {required ? t('common:required') : t('common:optional')}
          </span>
        </label>
        <button
          type="button"
          onClick={() => { void openUrl(applyUrl); }}
          className="text-meta text-primary hover:underline shrink-0"
        >
          {t('apiSettings.getKey')}
        </button>
      </div>
      <p className="text-meta text-muted-foreground">{desc}</p>
      <Input
        id={id}
        type="password"
        value={value}
        onChange={e => onChange(e.target.value)}
        placeholder={placeholder}
      />
    </div>
  );
}

/** 转写后整理文字稿的开关：点了立即生效，不走弹窗的保存 */
function TranscribeCleanupToggle() {
  const { t } = useTranslation('settings');
  const [on, setOn] = useState(true);
  useEffect(() => {
    let alive = true;
    void getTranscribeCleanup().then(v => { if (alive) setOn(v); });
    return () => { alive = false; };
  }, []);
  return (
    <label className="flex items-center justify-between gap-4">
      <span className="text-meta text-muted-foreground">{t('apiSettings.transcribeCleanup')}</span>
      <Switch
        size="sm"
        checked={on}
        onCheckedChange={checked => {
          setOn(checked);
          void setTranscribeCleanup(checked).catch(err => console.warn('[settings] transcribe cleanup', err));
        }}
      />
    </label>
  );
}

/**
 * 关于：当前版本 + 手动查更新。
 * 查到新版不在这儿开窗，而是交给 useUpdateStore——UpdateDialog 全 app 只挂在 App.tsx 那一份。
 */
function AboutSection() {
  const { t } = useTranslation('settings');
  const showUpdate = useUpdateStore(s => s.showUpdate);
  // 非桌面环境（浏览器预览）拿不到版本号，显示「—」
  const [version, setVersion] = useState<string | null>(null);
  const [checkState, setCheckState] = useState<'idle' | 'checking' | 'latest' | 'error'>('idle');

  useEffect(() => { void getAppVersion().then(setVersion); }, []);

  const handleCheck = async () => {
    setCheckState('checking');
    const result = await checkForUpdateResult();
    if (result.status === 'available') {
      showUpdate(result.update, true);
      setCheckState('idle');
    } else {
      setCheckState(result.status === 'latest' ? 'latest' : 'error');
    }
  };

  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-meta text-foreground">{t('about.version', { version: version ?? '—' })}</span>
        <Button
          variant="outline"
          size="sm"
          disabled={checkState === 'checking'}
          onClick={() => { void handleCheck(); }}
        >
          {t('about.checkForUpdates')}
        </Button>
      </div>
      {checkState !== 'idle' && (
        <p className="text-meta text-muted-foreground">
          {checkState === 'checking' && t('about.checking')}
          {checkState === 'latest' && t('about.upToDate')}
          {checkState === 'error' && t('about.checkFailed')}
        </p>
      )}
      <DiagnosticsRow />
    </div>
  );
}

/** 导出本地诊断日志（错误、长任务、慢命令；主进程拼成一个文件，弹保存框） */
function DiagnosticsRow() {
  const { t } = useTranslation('settings');
  const [busy, setBusy] = useState(false);
  if (!isDesktop()) return null;
  const handleExport = async () => {
    setBusy(true);
    try {
      await flushDiag();
      const path = await invoke<string | null>('diag_export');
      if (path) toast.success(t('about.exportDiagnosticsDone', { path }));
    } catch {
      toast.error(t('about.exportDiagnosticsFailed'));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex items-center justify-between gap-2 pt-1">
      <span className="text-meta text-muted-foreground">{t('about.exportDiagnosticsHint')}</span>
      <Button variant="outline" size="sm" className="shrink-0" disabled={busy} onClick={() => { void handleExport(); }}>
        {t('about.exportDiagnostics')}
      </Button>
    </div>
  );
}

export function ApiKeySettingsDialog({ open, onOpenChange }: ApiKeySettingsDialogProps) {
  const { t } = useTranslation(['settings', 'common']);
  const setApiKey = useTranslationStore(s => s.setApiKey);
  const [deepseekDraft, setDeepseekDraft] = useState('');
  const [siliconflowDraft, setSiliconflowDraft] = useState('');
  const [dashscopeDraft, setDashscopeDraft] = useState('');
  const [tavilyDraft, setTavilyDraft] = useState('');
  const [bochaDraft, setBochaDraft] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;

    const loadKeys = async () => {
      const [deepseek, siliconflow, dashscope, tavily, bocha] = await Promise.all([
        getApiKey().catch(() => ''),
        getSiliconflowKey().catch(() => ''),
        getDashscopeKey().catch(() => ''),
        getKeychainKey('tavily', 'tavily_api_key').catch(() => ''),
        getKeychainKey('bocha', 'bocha_api_key').catch(() => ''),
      ]);
      if (cancelled) return;
      setDeepseekDraft(deepseek);
      setSiliconflowDraft(siliconflow);
      setDashscopeDraft(dashscope);
      setTavilyDraft(tavily);
      setBochaDraft(bocha);
    };

    void loadKeys();
    return () => { cancelled = true; };
  }, [open]);

  const handleSave = async () => {
    setSaving(true);
    try {
      await Promise.all([
        setApiKey(deepseekDraft.trim()),
        saveSiliconflowKey(siliconflowDraft.trim()),
        saveDashscopeKey(dashscopeDraft.trim()),
        saveKeychainKey('tavily', tavilyDraft.trim(), 'tavily_api_key'),
        saveKeychainKey('bocha', bochaDraft.trim(), 'bocha_api_key'),
      ]);
      toast.success(t('apiKeySaved'));
      onOpenChange(false);
    } catch (err) {
      console.error('[ApiKeySettingsDialog] save failed:', err);
      toast.error(t('common:saveFailedSeeConsole'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] grid-rows-[auto_minmax(0,1fr)_auto] sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t('apiSettings.title')}</DialogTitle>
          <DialogDescription>
            {t('apiSettings.description')}
          </DialogDescription>
        </DialogHeader>

        <div className="-mx-4 space-y-4 overflow-y-auto overscroll-contain px-4">
          <KeyField
            id="deepseek-api-key"
            label="DeepSeek API Key"
            desc={t('apiSettings.deepseekDesc')}
            required
            applyUrl="https://platform.deepseek.com/api_keys"
            placeholder="sk-..."
            value={deepseekDraft}
            onChange={setDeepseekDraft}
          />

          <KeyField
            id="siliconflow-api-key"
            label={t('apiSettings.siliconflowLabel')}
            desc={t('apiSettings.siliconflowDesc')}
            required
            applyUrl="https://cloud.siliconflow.cn/account/ak"
            placeholder="sk-..."
            value={siliconflowDraft}
            onChange={setSiliconflowDraft}
          />

          <div className="space-y-2">
            <KeyField
              id="dashscope-api-key"
              label={t('apiSettings.dashscopeLabel')}
              desc={t('apiSettings.dashscopeDesc')}
              required={false}
              applyUrl="https://bailian.console.aliyun.com/"
              placeholder={t('apiSettings.dashscopePlaceholder')}
              value={dashscopeDraft}
              onChange={setDashscopeDraft}
            />
            <TranscribeCleanupToggle />
          </div>

          <KeyField
            id="tavily-api-key"
            label="Tavily API Key"
            desc={t('apiSettings.tavilyDesc')}
            required={false}
            applyUrl="https://app.tavily.com/"
            placeholder="tvly-..."
            value={tavilyDraft}
            onChange={setTavilyDraft}
          />

          <KeyField
            id="bocha-api-key"
            label={t('apiSettings.bochaLabel')}
            desc={t('apiSettings.bochaDesc')}
            required={false}
            applyUrl="https://open.bochaai.com/"
            placeholder="bocha-..."
            value={bochaDraft}
            onChange={setBochaDraft}
          />

          {/* 连接 Claude（云端中转）：状态 + 配对码，同样不参与本弹窗的保存/取消 */}
          <div className="pt-4 border-t">
            <ConnectClaudeSection />
          </div>

          {/* 浏览器插件导入：只读展示 + 复制，不参与本弹窗的保存/取消 */}
          <div className="pt-4 border-t">
            <ExtensionImportSection />
          </div>

          {/* 数据：体检结果、模型用量、从备份恢复（只在桌面版），不参与本弹窗的保存/取消 */}
          {isDesktop() && (
            <div className="pt-4 border-t">
              <DataSection />
            </div>
          )}

          {/* 关于：版本与手动查更新（自动检查在启动 8 秒后跑一次，见 useUpdateCheck） */}
          <div className="pt-4 border-t">
            <AboutSection />
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>
            {t('common:cancel')}
          </Button>
          <Button onClick={handleSave} disabled={saving}>
            {saving ? t('common:saving') : t('common:save')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
