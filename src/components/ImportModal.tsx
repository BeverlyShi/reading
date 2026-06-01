import { useState, useRef, useCallback } from 'react';
import { toast } from 'sonner';
import { Loader2, FileText, Link, Upload } from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useBookStore } from '@/stores/bookStore';
import { pickBookFiles } from '@/services/fileService';

interface ImportModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

type Tab = 'file' | 'url';

export function ImportModal({ open, onOpenChange }: ImportModalProps) {
  const { importBooks } = useBookStore();
  const [tab, setTab] = useState<Tab>('file');
  const [url, setUrl] = useState('');
  const [loading, setLoading] = useState(false);
  const urlInputRef = useRef<HTMLInputElement>(null);

  const handleDeepParseError = useCallback((_bookId: string, error: string) => {
    if (error === 'SCANNED_PDF') {
      toast.warning('该 PDF 为扫描版（无文字层），无法提取文本，但已添加至书架');
    }
  }, []);

  const handleFileImport = useCallback(async () => {
    const sources = await pickBookFiles();
    if (!sources.length) return;
    setLoading(true);
    try {
      const results = await importBooks(sources, handleDeepParseError);
      const added  = results.filter(r => r.book).length;
      const dupes  = results.filter(r => r.error === 'DUPLICATE').length;
      const failed = results.filter(r => r.error === 'PARSE_FAILED').length;
      if (added  > 0) toast.success(`已导入 ${added} 个文件`);
      if (dupes  > 0) toast.warning(`${dupes} 个文件已在书架中`);
      if (failed > 0) toast.error(`${failed} 个文件解析失败`);
      if (added > 0) onOpenChange(false);
    } catch {
      toast.error('导入失败，请重试');
    } finally {
      setLoading(false);
    }
  }, [importBooks, handleDeepParseError, onOpenChange]);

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
        toast.success('文章已导入');
        setUrl('');
        onOpenChange(false);
      } else if (result?.error === 'DUPLICATE') {
        toast.warning('该文章已在书架中');
      } else {
        toast.error('无法解析该网页，请确认地址是否正确');
      }
    } catch (err) {
      const msg = String(err);
      if (msg.includes('HTTP 403') || msg.includes('HTTP 401')) {
        toast.error('该网页需要登录才能访问，无法导入');
      } else if (msg.includes('HTTP')) {
        toast.error(`网页访问失败（${msg.match(/HTTP \d+/)?.[0] ?? '网络错误'}），请检查 URL`);
      } else if (msg.includes('READABILITY_FAILED')) {
        toast.error('无法提取正文，该页面可能需要 JavaScript 渲染或登录');
      } else {
        toast.error('导入失败，请检查网络或 URL 是否有效');
      }
    } finally {
      setLoading(false);
    }
  }, [url, importBooks, handleDeepParseError, onOpenChange]);

  const handleKeyDown = useCallback((e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && !loading) handleUrlImport();
  }, [handleUrlImport, loading]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>添加内容</DialogTitle>
        </DialogHeader>

        {/* Tab switcher */}
        <div className="flex gap-1 p-1 bg-muted rounded-lg">
          <button
            className={`flex-1 flex items-center justify-center gap-1.5 py-1.5 px-3 rounded-md text-sm font-medium transition-colors ${
              tab === 'file'
                ? 'bg-background text-foreground shadow-sm'
                : 'text-muted-foreground hover:text-foreground'
            }`}
            onClick={() => setTab('file')}
            disabled={loading}
          >
            <FileText className="h-3.5 w-3.5" />
            选择文件
          </button>
          <button
            className={`flex-1 flex items-center justify-center gap-1.5 py-1.5 px-3 rounded-md text-sm font-medium transition-colors ${
              tab === 'url'
                ? 'bg-background text-foreground shadow-sm'
                : 'text-muted-foreground hover:text-foreground'
            }`}
            onClick={() => { setTab('url'); setTimeout(() => urlInputRef.current?.focus(), 50); }}
            disabled={loading}
          >
            <Link className="h-3.5 w-3.5" />
            粘贴 URL
          </button>
        </div>

        {/* File import panel */}
        {tab === 'file' && (
          <div className="flex flex-col items-center gap-3 py-4">
            <div className="flex flex-col items-center gap-1 text-muted-foreground text-sm text-center">
              <Upload className="h-8 w-8 opacity-40" />
              <p>支持 EPUB 和 PDF 格式</p>
            </div>
            <Button onClick={handleFileImport} disabled={loading} className="w-full">
              {loading
                ? <><Loader2 className="h-4 w-4 mr-2 animate-spin" />导入中…</>
                : '选择文件'}
            </Button>
          </div>
        )}

        {/* URL import panel */}
        {tab === 'url' && (
          <div className="flex flex-col gap-3 py-2">
            <p className="text-sm text-muted-foreground">粘贴网页文章的 URL，应用将自动提取正文</p>
            <Input
              ref={urlInputRef}
              placeholder="https://example.com/article"
              value={url}
              onChange={e => setUrl(e.target.value)}
              onKeyDown={handleKeyDown}
              disabled={loading}
            />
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
