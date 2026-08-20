import { useEffect, useState } from 'react';
import { toast } from 'sonner';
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

interface ApiKeySettingsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function ApiKeySettingsDialog({ open, onOpenChange }: ApiKeySettingsDialogProps) {
  const setApiKey = useTranslationStore(s => s.setApiKey);
  const [deepseekDraft, setDeepseekDraft] = useState('');
  const [embeddingDraft, setEmbeddingDraft] = useState('');
  const [dashscopeDraft, setDashscopeDraft] = useState('');
  const [tavilyDraft, setTavilyDraft] = useState('');
  const [bochaDraft, setBochaDraft] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;

    const loadKeys = async () => {
      const [deepseek, embedding, dashscope, tavily, bocha] = await Promise.all([
        getApiKey().catch(() => ''),
        getSiliconflowKey().catch(() => ''),
        getDashscopeKey().catch(() => ''),
        getKeychainKey('tavily', 'tavily_api_key').catch(() => ''),
        getKeychainKey('bocha', 'bocha_api_key').catch(() => ''),
      ]);
      if (cancelled) return;
      setDeepseekDraft(deepseek);
      setEmbeddingDraft(embedding);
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
        saveSiliconflowKey(embeddingDraft.trim()),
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
            配置 DeepSeek、语义检索与视频/音频转写所需的密钥。
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="space-y-2">
            <label className="text-xs font-medium text-muted-foreground" htmlFor="deepseek-api-key">
              DeepSeek API Key
            </label>
            <Input
              id="deepseek-api-key"
              type="password"
              value={deepseekDraft}
              onChange={e => setDeepseekDraft(e.target.value)}
              placeholder="sk-..."
            />
          </div>

          <div className="space-y-2">
            <label className="text-xs font-medium text-muted-foreground" htmlFor="embedding-api-key">
              Embedding Proxy Token
            </label>
            <Input
              id="embedding-api-key"
              type="password"
              value={embeddingDraft}
              onChange={e => setEmbeddingDraft(e.target.value)}
              placeholder="proxy token"
            />
          </div>

          <div className="space-y-2">
            <label className="text-xs font-medium text-muted-foreground" htmlFor="dashscope-api-key">
              阿里云百炼 API Key（视频/音频转写）
            </label>
            <Input
              id="dashscope-api-key"
              type="password"
              value={dashscopeDraft}
              onChange={e => setDashscopeDraft(e.target.value)}
              placeholder="sk-...（Paraformer 语音转写用）"
            />
          </div>

          <div className="space-y-2">
            <label className="text-xs font-medium text-muted-foreground" htmlFor="tavily-api-key">
              Tavily API Key（联网搜索）
            </label>
            <Input
              id="tavily-api-key"
              type="password"
              value={tavilyDraft}
              onChange={e => setTavilyDraft(e.target.value)}
              placeholder="tvly-..."
            />
          </div>

          <div className="space-y-2">
            <label className="text-xs font-medium text-muted-foreground" htmlFor="bocha-api-key">
              博查 API Key（联网搜索）
            </label>
            <Input
              id="bocha-api-key"
              type="password"
              value={bochaDraft}
              onChange={e => setBochaDraft(e.target.value)}
              placeholder="bocha-..."
            />
          </div>

          {/* 浏览器插件导入：只读展示 + 复制，不参与本弹窗的保存/取消 */}
          <div className="pt-4 border-t">
            <ExtensionImportSection />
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
