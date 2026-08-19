/**
 * ArticleViewPanel — 产出物阅读面板（生成文章 批次C）
 *
 * 点开画布上的产出物节点即到这里：生成中看流式、可停止；写完了就是阅读 + 复制 + 导出 .md。
 * 形态是居中大模态（约七成视口）——一篇文章要读得下去，侧栏那点宽度不够。
 *
 * 内容两路来：store 里那行（标题 / 状态 / 正文的初值，来自库）+ articleEvents 的流式增量。
 * delta 刻意不进 store（每 token 重渲整块画布），所以正文的实时那一份由本面板自己持有。
 */

import { useCallback, useEffect, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkCjkFriendly from 'remark-cjk-friendly/parseOnly';
import remarkCjkFriendlyGfmStrikethrough from 'remark-cjk-friendly-gfm-strikethrough/parseOnly';
import { Check, Copy, Download, Loader2, Square } from 'lucide-react';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { cn } from '@/lib/utils';
import { useCanvasStore } from '@/stores/canvasStore';
import { onArticleWrite } from '@/services/canvas/articleEvents';
import { abortArticleWrite } from '@/services/articleDraftService';
import type { CanvasArticleStatus } from '@/services/canvas/types';
import { copyDraft, downloadDraft, draftFileName } from './articleDraft';
import { scopeLabelOf } from './articleOverlay';

export function ArticleViewPanel({ articleId, open, onOpenChange }: {
  articleId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const article = useCanvasStore(s => s.articles.find(a => a.id === articleId));
  const [text, setText] = useState('');
  const [status, setStatus] = useState<CanvasArticleStatus>('done');
  const [copied, setCopied] = useState(false);

  // 打开时先从 store 那行取初值（终态文章到此即已渲完），再挂上流式订阅接住后续增量。
  // store 行走 getState 读、不进依赖：它每次写作事件都会换身份，进依赖等于反复重订阅。
  useEffect(() => {
    if (!open) return;
    const row = useCanvasStore.getState().articles.find(a => a.id === articleId);
    setText(row?.content ?? '');
    setStatus(row?.status ?? 'done');
    return onArticleWrite(event => {
      if (event.type === 'begin') {
        if (event.article.id !== articleId) return;
        setText(event.article.content);
        setStatus(event.article.status);
        return;
      }
      if (event.articleId !== articleId) return;
      setText(event.content);
      if (event.type === 'finish') setStatus(event.status);
    });
  }, [open, articleId]);

  const handleCopy = useCallback(async () => {
    await copyDraft(text);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1500);
  }, [text]);

  const title = article?.title ?? '';
  const scopeLabel = article ? scopeLabelOf(article) : '';
  const generating = status === 'generating';
  const hasText = text.trim().length > 0;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="flex h-[76vh] max-h-[76vh] w-[min(72vw,1100px)] max-w-none flex-col gap-0 p-0 sm:max-w-none"
        data-testid="article-view-panel"
      >
        <div className="flex shrink-0 items-center gap-2 border-b border-border px-4 py-3">
          <div className="min-w-0 flex-1">
            <DialogTitle className="text-sm font-semibold">{title || '文章'}</DialogTitle>
            <div className="mt-0.5 truncate text-[11px] text-muted-foreground" title={scopeLabel}>
              {scopeLabel} · 同一范围重新生成会覆盖这一篇
            </div>
          </div>
          {generating ? (
            <button
              type="button"
              onClick={() => { abortArticleWrite(articleId); }}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-border px-2.5 py-1 text-[12px] text-foreground hover:bg-muted"
            >
              <Square className="h-3 w-3" />
              停止
            </button>
          ) : (
            <>
              <button
                type="button"
                onClick={() => { void handleCopy(); }}
                disabled={!hasText}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-border px-2.5 py-1 text-[12px] text-foreground hover:bg-muted disabled:opacity-50"
              >
                {copied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                {copied ? '已复制' : '复制'}
              </button>
              <button
                type="button"
                onClick={() => downloadDraft(text, draftFileName(title))}
                disabled={!hasText}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-border px-2.5 py-1 text-[12px] text-foreground hover:bg-muted disabled:opacity-50"
              >
                <Download className="h-3 w-3" />
                导出 Markdown
              </button>
            </>
          )}
        </div>

        <div className="min-h-0 flex-1 overflow-auto px-6 py-4">
          <div className={cn(
            'prose prose-sm prose-neutral dark:prose-invert max-w-none',
            '[&>h2]:mt-5 [&>h2]:mb-2 [&>h3]:mt-4 [&>h3]:mb-1.5 [&>p]:my-2',
            '[&>h2:first-child]:mt-0',
          )}>
            <ReactMarkdown
              remarkPlugins={[remarkGfm, remarkCjkFriendly, remarkCjkFriendlyGfmStrikethrough]}
            >
              {text}
            </ReactMarkdown>
          </div>
          {generating && (
            <div className="mt-3 flex items-center gap-1.5 text-[12px] text-muted-foreground">
              <Loader2 className="h-3 w-3 animate-spin" />
              正在按大纲成文…
            </div>
          )}
          {status === 'aborted' && (
            <div className="mt-3 text-[12px] text-muted-foreground">已停止，上面是已经写出的部分。</div>
          )}
          {status === 'error' && (
            <div className="mt-3 text-[12px] text-destructive">生成中断了，上面是已经写出的部分。</div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
