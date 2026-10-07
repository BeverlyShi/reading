import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { openUrl } from '@tauri-apps/plugin-opener';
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
import { ExtensionImportSection } from '@/components/ExtensionImportSection';
import { getApiKey } from '@/services/translationService';
import { getSiliconflowKey, saveSiliconflowKey } from '@/services/embeddingService';
import { getDashscopeKey, saveDashscopeKey } from '@/services/transcriptionService';
import { getKeychainKey, saveKeychainKey } from '@/services/apiKeyStore';
import { useTranslationStore } from '@/stores/translationStore';
import { useUpdateStore } from '@/stores/updateStore';
import { checkForUpdateResult, getAppVersion } from '@/services/updater';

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
  return (
    <div className="space-y-1.5">
      <div className="flex items-baseline justify-between gap-2">
        <label className="text-[11px] text-foreground" htmlFor={id}>
          {label}
          {/* design-token-exception: main 原 10px，只缩不放 */}
          <span className="ml-1.5 text-[10px] font-normal text-muted-foreground">
            {required ? '必填' : '可选'}
          </span>
        </label>
        <button
          type="button"
          onClick={() => { void openUrl(applyUrl); }}
          className="text-[11px] text-brand hover:underline shrink-0"
        >
          去获取
        </button>
      </div>
      <p className="text-[11px] text-muted-foreground">{desc}</p>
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

/**
 * 关于：当前版本 + 手动查更新。
 * 查到新版不在这儿开窗，而是交给 useUpdateStore——UpdateDialog 全 app 只挂在 App.tsx 那一份。
 */
function AboutSection() {
  const showUpdate = useUpdateStore(s => s.showUpdate);
  // 非 Tauri 环境（浏览器预览）拿不到版本号，显示「—」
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
        <span className="text-[11px] text-foreground">当前版本 {version ?? '—'}</span>
        <Button
          variant="outline"
          size="sm"
          disabled={checkState === 'checking'}
          onClick={() => { void handleCheck(); }}
        >
          检查更新
        </Button>
      </div>
      {checkState !== 'idle' && (
        <p className="text-[11px] text-muted-foreground">
          {checkState === 'checking' && '检查中'}
          {checkState === 'latest' && '已是最新版本'}
          {checkState === 'error' && '检查失败，稍后再试'}
        </p>
      )}
    </div>
  );
}

export function ApiKeySettingsDialog({ open, onOpenChange }: ApiKeySettingsDialogProps) {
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
      toast.success('API Key 已保存');
      onOpenChange(false);
    } catch (err) {
      console.error('[ApiKeySettingsDialog] 保存失败:', err);
      toast.error('保存失败，请查看控制台');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>API 设置</DialogTitle>
          <DialogDescription>
            问集不带 AI 账号，AI 功能用你自己的 API key。key 只存在本机系统钥匙串里。
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <KeyField
            id="deepseek-api-key"
            label="DeepSeek API Key"
            desc="对话、翻译、wiki 提炼"
            required
            applyUrl="https://platform.deepseek.com/api_keys"
            placeholder="sk-..."
            value={deepseekDraft}
            onChange={setDeepseekDraft}
          />

          <KeyField
            id="siliconflow-api-key"
            label="硅基流动 API Key"
            desc="向量检索与精排"
            required
            applyUrl="https://cloud.siliconflow.cn/account/ak"
            placeholder="sk-..."
            value={siliconflowDraft}
            onChange={setSiliconflowDraft}
          />

          <KeyField
            id="dashscope-api-key"
            label="阿里云百炼 API Key"
            desc="音频/视频转写"
            required={false}
            applyUrl="https://bailian.console.aliyun.com/"
            placeholder="sk-...（Paraformer 语音转写用）"
            value={dashscopeDraft}
            onChange={setDashscopeDraft}
          />

          <KeyField
            id="tavily-api-key"
            label="Tavily API Key"
            desc="网页搜索与网页正文提取"
            required={false}
            applyUrl="https://app.tavily.com/"
            placeholder="tvly-..."
            value={tavilyDraft}
            onChange={setTavilyDraft}
          />

          <KeyField
            id="bocha-api-key"
            label="博查 API Key"
            desc="网页搜索，中文结果更好"
            required={false}
            applyUrl="https://open.bochaai.com/"
            placeholder="bocha-..."
            value={bochaDraft}
            onChange={setBochaDraft}
          />

          {/* 浏览器插件导入：只读展示 + 复制，不参与本弹窗的保存/取消 */}
          <div className="pt-4 border-t">
            <ExtensionImportSection />
          </div>

          {/* 关于：版本与手动查更新（自动检查在启动 8 秒后跑一次，见 useUpdateCheck） */}
          <div className="pt-4 border-t">
            <AboutSection />
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>
            取消
          </Button>
          <Button onClick={handleSave} disabled={saving}>
            {saving ? '保存中' : '保存'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
