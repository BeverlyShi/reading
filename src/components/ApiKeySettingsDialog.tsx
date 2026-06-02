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
import { getApiKey } from '@/services/translationService';
import { getSiliconflowKey, saveSiliconflowKey } from '@/services/embeddingService';
import { useTranslationStore } from '@/stores/translationStore';

interface ApiKeySettingsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function ApiKeySettingsDialog({ open, onOpenChange }: ApiKeySettingsDialogProps) {
  const setApiKey = useTranslationStore(s => s.setApiKey);
  const [deepseekDraft, setDeepseekDraft] = useState('');
  const [embeddingDraft, setEmbeddingDraft] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;

    const loadKeys = async () => {
      const [deepseek, embedding] = await Promise.all([
        getApiKey().catch(() => ''),
        getSiliconflowKey().catch(() => ''),
      ]);
      if (cancelled) return;
      setDeepseekDraft(deepseek);
      setEmbeddingDraft(embedding);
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
            配置 DeepSeek 与语义检索所需的密钥。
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
