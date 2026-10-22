import { useState, useRef, useCallback, useEffect } from 'react';
import { toast } from 'sonner';
import { useTranslation } from 'react-i18next';
import { Loader2, FileText, Link, Upload, Plus, Globe } from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useBookStore } from '@/stores/bookStore';
import { pickBookFiles, isSupportedImportPath, getExtension } from '@/services/fileService';
import { importErrorText } from '@/services/importErrorMessages';

interface ImportModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** 导入完成后只回传本次真正落库的 book IDs；重复与失败不会混入 */
  onImported?: (bookIds: string[]) => void | Promise<void>;
  /** 打开时直接停在「网址」页并填好这个地址（订阅面板里网址没找到订阅源，改当文章导入） */
  initialUrl?: string;
}

type Tab = 'file' | 'url';

const TABS = [
  { id: 'file', labelKey: 'modal.tabs.file', icon: FileText },
  { id: 'url', labelKey: 'modal.tabs.url', icon: Link },
] as const satisfies readonly { id: Tab; labelKey: string; icon: typeof FileText }[];

export function ImportModal({ open, onOpenChange, onImported, initialUrl }: ImportModalProps) {
  const { t } = useTranslation('import');
  const { importBooks } = useBookStore();
  const [tab, setTab] = useState<Tab>('file');
  const [url, setUrl] = useState('');
  const [loading, setLoading] = useState(false);
  const urlInputRef = useRef<HTMLInputElement>(null);

  // 带着网址打开：切到「网址」页、填好，光标进输入框，回车即导入
  useEffect(() => {
    if (!open || !initialUrl) return;
    setTab('url');
    setUrl(initialUrl);
    setTimeout(() => urlInputRef.current?.focus(), 0);
  }, [open, initialUrl]);

  const handleDeepParseError = useCallback((_bookId: string, error: string) => {
    if (error === 'SCANNED_PDF') {
      toast.warning(t('modal.scannedPdf'));
    }
  }, [t]);

  const notifyImported = useCallback(async (bookIds: string[]) => {
    if (!bookIds.length || !onImported) return;
    try {
      await onImported(bookIds);
    } catch {
      // 原始资料已经成功落库；关联是后续动作，失败不能把导入误报成失败。
      toast.error(t('modal.linkTopicFailed'));
    }
  }, [onImported, t]);

  const handleFileImport = useCallback(async () => {
    const picked = await pickBookFiles();
    if (!picked.length) return;
    // 冷门容器（mkv/webm 等）兜底：原生对话框已按扩展名过滤，但浏览器 accept 非强制/未来拖拽可能混入 → 拦下并提示
    const unsupported = picked.filter(s => !isSupportedImportPath(s.path));
    if (unsupported.length) {
      const exts = [...new Set(unsupported.map(s => '.' + getExtension(s.path)))].join(t('modal.listSeparator'));
      toast.error(t('modal.unsupportedFormat', { exts }));
    }
    const sources = picked.filter(s => isSupportedImportPath(s.path));
    if (!sources.length) return;
    setLoading(true);
    try {
      const results = await importBooks(sources, handleDeepParseError);
      const importedIds = results.flatMap(result => result.book ? [result.book.id] : []);
      const added  = results.filter(r => r.book).length;
      const dupes  = results.filter(r => r.error === 'DUPLICATE').length;
      const failed = results.filter(r => r.error === 'PARSE_FAILED').length;
      if (added  > 0) toast.success(t('modal.importedFiles', { count: added }));
      if (dupes  > 0) toast.warning(t('modal.duplicateFiles', { count: dupes }));
      if (failed > 0) toast.error(t('modal.failedFiles', { count: failed }));
      await notifyImported(importedIds);
      if (added > 0) onOpenChange(false);
    } catch {
      toast.error(t('modal.importFailed'));
    } finally {
      setLoading(false);
    }
  }, [importBooks, handleDeepParseError, notifyImported, onOpenChange, t]);

  const handleUrlImport = useCallback(async () => {
    const trimmed = url.trim();
    if (!trimmed) return;
    if (!trimmed.startsWith('http://') && !trimmed.startsWith('https://')) {
      toast.error(t('modal.invalidUrl'));
      return;
    }
    setLoading(true);
    try {
      const results = await importBooks(
        [{ type: 'path', path: trimmed }],
        handleDeepParseError,
      );
      const result = results[0];
      if (result?.book) {
        // BEV-250：播客单集落 transcript，导入即后台转写
        toast.success(result.book.format === 'transcript' ? t('modal.podcastImported') : t('modal.articleImported'));
        setUrl('');
        await notifyImported([result.book.id]);
        onOpenChange(false);
      } else if (result?.error === 'DUPLICATE') {
        toast.warning(t('modal.duplicateUrl'));
      } else {
        toast.error(importErrorText(result?.errorMessage, t('modal.parseUrlFailed')));
      }
    } catch (err) {
      toast.error(importErrorText(String(err), t('modal.networkFailed')));
    } finally {
      setLoading(false);
    }
  }, [url, importBooks, handleDeepParseError, notifyImported, onOpenChange, t]);

  const handleKeyDown = useCallback((e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && !loading) handleUrlImport();
  }, [handleUrlImport, loading]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[420px]">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Plus className="size-3.5 text-foreground/70" />
            {t('modal.title')}
          </DialogTitle>
        </DialogHeader>

        {/* Tab switcher with underline indicator */}
        <div className="relative flex border-b border-border">
          {TABS.map(({ id, labelKey, icon: Icon }) => (
            <button
              key={id}
              className={`relative flex-1 flex items-center justify-center gap-2 py-2.5 text-xs transition-colors duration-200 ${
                tab === id
                  ? 'text-foreground'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
              onClick={() => {
                setTab(id);
                if (id === 'url') setTimeout(() => urlInputRef.current?.focus(), 0);
              }}
              disabled={loading}
            >
              <Icon className="size-3.5" />
              {t(labelKey)}
            </button>
          ))}
          <span
            className="absolute bottom-0 h-[2px] bg-foreground rounded-full transition-all duration-200 ease-out"
            style={{
              left: tab === 'file' ? '0%' : '50%',
              width: '50%',
            }}
          />
        </div>

        {/* File import panel */}
        {tab === 'file' && (
          <div className="flex flex-col gap-4 py-1">
            <button
              onClick={handleFileImport}
              disabled={loading}
              className="group flex flex-col items-center justify-center gap-3 rounded-lg border-2 border-dashed border-border py-8 px-4 transition-colors duration-200 hover:border-foreground/25 hover:bg-muted/30 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <div className="flex h-12 w-12 items-center justify-center rounded-full bg-muted/50 transition-colors duration-200 group-hover:bg-muted">
                <Upload className="size-4 text-muted-foreground" />
              </div>
              <div className="flex flex-col items-center gap-1">
                <p className="text-[13px] text-foreground">{t('modal.clickToChoose')}</p>
                <div className="flex flex-wrap items-center justify-center gap-1.5">
                  {['EPUB', 'PDF', 'TXT', 'MP4', 'MP3'].map(fmt => (
                    <span
                      key={fmt}
                      className="inline-flex items-center rounded-md border border-border px-2 py-0.5 text-[11px] text-muted-foreground"
                    >
                      {fmt}
                    </span>
                  ))}
                </div>
              </div>
            </button>
            {loading && (
              <div className="flex items-center justify-center gap-2 text-[13px] text-muted-foreground">
                <Loader2 className="size-3.5 animate-spin" />
                {t('modal.importing')}
              </div>
            )}
          </div>
        )}

        {/* URL import panel */}
        {tab === 'url' && (
          <div className="flex flex-col gap-3 py-1">
            <p className="text-[13px] text-muted-foreground">{t('modal.urlHint')}</p>
            <div className="relative">
              <Globe className="absolute left-3 top-1/2 -translate-y-1/2 size-3.5 text-muted-foreground pointer-events-none" />
              <Input
                ref={urlInputRef}
                placeholder="https://example.com/article"
                value={url}
                onChange={e => setUrl(e.target.value)}
                onKeyDown={handleKeyDown}
                disabled={loading}
                className="pl-9"
              />
            </div>
            <Button
              onClick={handleUrlImport}
              disabled={loading || !url.trim()}
              className="w-full"
            >
              {loading
                ? <><Loader2 className="size-3.5 mr-2 animate-spin" />{t('modal.fetching')}</>
                : t('modal.importArticle')}
            </Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
