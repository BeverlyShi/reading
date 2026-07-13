import { X, ExternalLink } from 'lucide-react';
import { cn } from '@/lib/utils';
import { isTauri } from '@/services/env';
import type { WebCitation } from '@/services/citationLocator';

/**
 * BEV-329 PR2：网页引用浮层。
 * 点击 W 角标弹出，显示页面元数据和引文片段，支持打开原文。
 * 纯受控（开关状态由调用方管理）。
 */
export function WebCitationPopover({
  citation,
  open,
  onClose,
  onOpenUrl,
}: {
  citation: WebCitation;
  open: boolean;
  onClose: () => void;
  onOpenUrl?: () => void;
}) {
  if (!open) return null;

  const handleOpenUrl = () => {
    onOpenUrl?.();
    if (isTauri()) {
      const { openUrl } = require('@tauri-apps/plugin-opener');
      void openUrl(citation.url);
    } else {
      window.open(citation.url, '_blank');
    }
  };

  // 提取域名（用于显示和后备标题）
  const urlObj = new URL(citation.url);
  const hostname = urlObj.hostname || citation.url;

  // 标题：优先用 pageTitle，无则用域名
  const title = citation.pageTitle || hostname;

  // 日期格式化（仅显示发布时间，fetch 时间不展示）
  const formatDate = (dateStr?: string) => {
    if (!dateStr) return null;
    try {
      const date = new Date(dateStr);
      return date.toLocaleDateString('zh-CN', { month: 'short', day: 'numeric', year: '2-digit' });
    } catch {
      return null;
    }
  };
  const publishedDate = formatDate(citation.publishedAt);

  // 引文片段截断：最多 3 行
  const truncateQuote = (text: string, maxLines = 3) => {
    const lines = text.split('\n');
    if (lines.length <= maxLines) return text;
    return lines.slice(0, maxLines).join('\n') + '...';
  };

  return (
    // 半透明背景点击关闭
    <div className="fixed inset-0 z-50" onClick={onClose}>
      {/* 浮层容器 */}
      <div
        className={cn(
          'absolute bg-card border border-border rounded-xl shadow-lg p-3',
          'w-80 max-h-96 overflow-y-auto',
          'text-foreground text-[13px]',
        )}
        onClick={e => e.stopPropagation()}
        style={{
          // 定位在视口中央（实际使用时应由调用方用 portal + 定位元素位置）
          top: '50%',
          left: '50%',
          transform: 'translate(-50%, -50%)',
        }}
      >
        {/* 关闭按钮 */}
        <button
          onClick={onClose}
          className="absolute top-2 right-2 p-1 rounded-sm hover:bg-foreground/10 transition-colors"
          aria-label="关闭"
        >
          <X size={16} />
        </button>

        {/* 标题 */}
        <h3 className="font-semibold text-[14px] pr-6 mb-2 line-clamp-2 break-words">{title}</h3>

        {/* 域名 */}
        <div className="text-muted-foreground text-[11px] mb-2 truncate">{hostname}</div>

        {/* 发布时间 */}
        {publishedDate && (
          <div className="text-muted-foreground text-[11px] mb-3">发布于 {publishedDate}</div>
        )}

        {/* 引文片段 */}
        <div className="bg-muted rounded-md p-2 mb-3 text-[12px] leading-relaxed max-h-32 overflow-hidden relative">
          <p className="whitespace-pre-wrap text-muted-foreground">{truncateQuote(citation.quote)}</p>
          {citation.quote.split('\n').length > 3 && (
            <div className="absolute inset-x-0 bottom-0 h-8 bg-gradient-to-t from-muted to-transparent" />
          )}
        </div>

        {/* 打开原文按钮 */}
        <button
          onClick={handleOpenUrl}
          className={cn(
            'w-full inline-flex items-center justify-center gap-2 px-3 py-2 rounded-md',
            'bg-brand text-white hover:bg-brand/90 transition-colors',
            'text-[12px] font-medium',
          )}
        >
          <ExternalLink size={14} />
          打开原文
        </button>
      </div>
    </div>
  );
}
