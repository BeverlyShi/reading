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

interface ImportModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

type Tab = 'file' | 'url';

/** 知乎抓取失败码 → 用户文案；非知乎错误返回 null（回退到通用提示）。 */
function zhihuErrorToast(msg?: string): string | null {
  if (!msg) return null;
  if (msg.includes('ZHIHU_LOGIN_REQUIRED')) return '该知乎回答需要登录才能查看，暂时无法导入';
  if (msg.includes('ZHIHU_RISK_WALL')) return '知乎触发了安全验证，请稍后再试';
  if (msg.includes('ZHIHU_CHALLENGE_FAILED')) return '知乎安全验证未通过，请稍后重试';
  if (msg.includes('ZHIHU_TIMEOUT')) return '抓取知乎回答超时，请检查网络后重试';
  if (msg.includes('ZHIHU_')) return '知乎回答抓取失败，请稍后重试';
  return null;
}

// BEV-250：播客适配器错误 → 用户可读提示
function podcastErrorToast(msg?: string): string | null {
  if (!msg) return null;
  if (msg.includes('UNSUPPORTED_PODCAST_SOURCE'))
    return '暂不支持该播客来源（如 Apple / Spotify），目前支持小宇宙和标准 RSS / Fireside';
  if (msg.includes('XIAOYUZHOU_PRIVATE_MEDIA')) return '该单集为付费 / 会员内容，无法获取音频';
  if (msg.includes('RSS_EPISODE_NOT_FOUND')) return '未在该播客 RSS 中找到这一期，请确认是单集链接';
  if (
    msg.includes('AUDIO_NOT_FOUND') ||
    msg.includes('ENCLOSURE_NOT_FOUND') ||
    msg.includes('RSS_NO_ITEMS') ||
    msg.includes('RSS_PARSE_FAILED')
  )
    return '未能从该链接解析出播客音频，请确认地址是否正确';
  return null;
}

const TABS: { id: Tab; label: string; icon: typeof FileText }[] = [
  { id: 'file', label: '选择文件', icon: FileText },
  { id: 'url', label: '粘贴链接', icon: Link },
];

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
    const picked = await pickBookFiles();
    if (!picked.length) return;
    // 冷门容器（mkv/webm 等）兜底：原生对话框已按扩展名过滤，但浏览器 accept 非强制/未来拖拽可能混入 → 拦下并提示
    const unsupported = picked.filter(s => !isSupportedImportPath(s.path));
    if (unsupported.length) {
      const exts = [...new Set(unsupported.map(s => '.' + getExtension(s.path)))].join('、');
      toast.error(`暂不支持该格式（${exts}），目前支持 epub/pdf 与 mp4/mov/m4a/mp3/wav`);
    }
    const sources = picked.filter(s => isSupportedImportPath(s.path));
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
        // BEV-250：播客单集落 transcript，导入即后台转写
        toast.success(result.book.format === 'transcript' ? '播客已导入，正在转写…' : '文章已导入');
        setUrl('');
        onOpenChange(false);
      } else if (result?.error === 'DUPLICATE') {
        toast.warning('该链接已在书架中');
      } else {
        const podcastMsg = podcastErrorToast(result?.errorMessage);
        const zhihuMsg = zhihuErrorToast(result?.errorMessage);
        toast.error(podcastMsg ?? zhihuMsg ?? '无法解析该网页，请确认地址是否正确');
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
                  {['EPUB', 'PDF', 'MP4', 'MOV', 'MP3'].map(fmt => (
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
