import { useState, useRef, useCallback } from 'react';
import { toast } from 'sonner';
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
}

type Tab = 'file' | 'url';

const TABS: { id: Tab; label: string; icon: typeof FileText }[] = [
  { id: 'file', label: '选择文件', icon: FileText },
  { id: 'url', label: '粘贴链接', icon: Link },
];

export function ImportModal({ open, onOpenChange, onImported }: ImportModalProps) {
  const { importBooks } = useBookStore();
  const [tab, setTab] = useState<Tab>('file');
  const [url, setUrl] = useState('');
  const [loading, setLoading] = useState(false);
  const urlInputRef = useRef<HTMLInputElement>(null);

  const handleDeepParseError = useCallback((_bookId: string, error: string) => {
    if (error === 'SCANNED_PDF') {
      toast.warning('该 PDF 为扫描版（无文字层），无法提取文本，但已导入');
    }
  }, []);

  const notifyImported = useCallback(async (bookIds: string[]) => {
    if (!bookIds.length || !onImported) return;
    try {
      await onImported(bookIds);
    } catch {
      // 原始资料已经成功落库；关联是后续动作，失败不能把导入误报成失败。
      toast.error('已导入到「未归类」，但关联当前主题失败，请稍后重试');
    }
  }, [onImported]);

  const handleFileImport = useCallback(async () => {
    const picked = await pickBookFiles();
    if (!picked.length) return;
    // 冷门容器（mkv/webm 等）兜底：原生对话框已按扩展名过滤，但浏览器 accept 非强制/未来拖拽可能混入 → 拦下并提示
    const unsupported = picked.filter(s => !isSupportedImportPath(s.path));
    if (unsupported.length) {
      const exts = [...new Set(unsupported.map(s => '.' + getExtension(s.path)))].join('、');
      toast.error(`暂不支持该格式（${exts}），目前支持 epub/pdf/txt 与 mp4/mov/m4a/mp3/wav`);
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
      if (added  > 0) toast.success(`已导入 ${added} 个文件`);
      if (dupes  > 0) toast.warning(`${dupes} 个文件已在「全部资料」中`);
      if (failed > 0) toast.error(`${failed} 个文件解析失败`);
      await notifyImported(importedIds);
      if (added > 0) onOpenChange(false);
    } catch {
      toast.error('导入失败，请重试');
    } finally {
      setLoading(false);
    }
  }, [importBooks, handleDeepParseError, notifyImported, onOpenChange]);

  const handleUrlImport = useCallback(async () => {
    const trimmed = url.trim();
    if (!trimmed) return;
    if (!trimmed.startsWith('http://') && !trimmed.startsWith('https://')) {
      toast.error('请输入完整的网页地址（以 http:// 或 https:// 开头）');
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
        toast.success(result.book.format === 'transcript' ? '播客已导入，正在转写…' : '文章已导入');
        setUrl('');
        await notifyImported([result.book.id]);
        onOpenChange(false);
      } else if (result?.error === 'DUPLICATE') {
        toast.warning('该链接已在「全部资料」中');
      } else {
        toast.error(importErrorText(result?.errorMessage, '无法解析该网页，请确认地址是否正确'));
      }
    } catch (err) {
      toast.error(importErrorText(String(err), '导入失败，请检查网络或 URL 是否有效'));
    } finally {
      setLoading(false);
    }
  }, [url, importBooks, handleDeepParseError, notifyImported, onOpenChange]);

  const handleKeyDown = useCallback((e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && !loading) handleUrlImport();
  }, [handleUrlImport, loading]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[420px]">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Plus className="h-4 w-4 text-foreground/70" />
            添加内容
          </DialogTitle>
        </DialogHeader>

        {/* Tab switcher with underline indicator */}
        <div className="relative flex border-b border-border">
          {TABS.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              className={`relative flex-1 flex items-center justify-center gap-2 py-2.5 text-sm font-medium transition-colors duration-200 ${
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
              <Icon className="h-4 w-4" />
              {label}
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
                <Upload className="h-5 w-5 text-muted-foreground" />
              </div>
              <div className="flex flex-col items-center gap-1">
                <p className="text-sm font-medium text-foreground">点击选择文件</p>
                <div className="flex flex-wrap items-center justify-center gap-1.5">
                  {['EPUB', 'PDF', 'TXT', 'MP4', 'MP3'].map(fmt => (
                    <span
                      key={fmt}
                      className="inline-flex items-center rounded-md border border-border px-2 py-0.5 text-[11px] font-medium text-muted-foreground"
                    >
                      {fmt}
                    </span>
                  ))}
                </div>
              </div>
            </button>
            {loading && (
              <div className="flex items-center justify-center gap-2 text-sm text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin" />
                导入中…
              </div>
            )}
          </div>
        )}

        {/* URL import panel */}
        {tab === 'url' && (
          <div className="flex flex-col gap-3 py-1">
            <p className="text-sm text-muted-foreground">粘贴文章链接提取正文，或播客单集链接（小宇宙 / RSS）转写为文字</p>
            <div className="relative">
              <Globe className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground pointer-events-none" />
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
                ? <><Loader2 className="h-4 w-4 mr-2 animate-spin" />正在抓取…</>
                : '导入文章'}
            </Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
