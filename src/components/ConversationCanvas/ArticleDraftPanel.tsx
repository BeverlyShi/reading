/**
 * ArticleDraftPanel — 文章草稿生成面板（大纲 2.0 · 阶段 5）
 *
 * 打开即开始生成：流式渐显 Markdown 预览、生成中可停止、完成后复制 / 导出 .md（PRD 6.4）。
 * 草稿是一次性快照，不落库、不反向改大纲——所以关掉面板这份文本就没了，导出入口必须显眼。
 *
 * 形态选模态弹窗而非侧栏内嵌：大纲侧栏固定 304px，读一篇文章太窄；模态是本仓库既有的
 * 全局打断形态（同 ImportModal / 各确认弹窗），不新造一套抽屉语言。
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkCjkFriendly from 'remark-cjk-friendly/parseOnly';
import remarkCjkFriendlyGfmStrikethrough from 'remark-cjk-friendly-gfm-strikethrough/parseOnly';
import { Check, Copy, Download, Loader2, Square } from 'lucide-react';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { cn } from '@/lib/utils';
import { generateArticleDraft, type ArticleDraftScope } from '@/services/articleDraftService';
import { copyDraft, downloadDraft, draftFileName } from './articleDraft';

type DraftStatus = 'streaming' | 'done' | 'aborted' | 'error';

export function ArticleDraftPanel({ open, onOpenChange, scope, title }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** 生成范围（整纲 / 单章）；面板每次打开按当前范围重新生成 */
  scope: ArticleDraftScope;
  /** 范围标题：面板副标题与导出文件名都用它 */
  title: string;
}) {
  const [status, setStatus] = useState<DraftStatus>('streaming');
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  const scopeKey = `${scope.topicId}|${scope.islandId ?? ''}`;

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    abortRef.current = controller;
    setStatus('streaming');
    setText('');
    setError(null);
    generateArticleDraft(scope, { onDelta: (_token, full) => setText(full) }, { signal: controller.signal })
      .then(result => {
        if (controller.signal.aborted && !result.aborted) return;
        setText(result.text);
        setStatus(result.aborted ? 'aborted' : 'done');
      })
      .catch(e => {
        if (controller.signal.aborted) return;
        setError(e instanceof Error ? e.message : String(e));
        setStatus('error');
      });
    return () => controller.abort();
    // scopeKey 而非 scope：父级每次渲染都会新建 scope 对象，按值比较才不会反复重发
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, scopeKey]);

  const stop = useCallback(() => {
    abortRef.current?.abort();
    setStatus('aborted');
  }, []);

  const handleCopy = useCallback(async () => {
    await copyDraft(text);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1500);
  }, [text]);

  const streaming = status === 'streaming';
  const hasText = text.trim().length > 0;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="flex h-[80vh] max-h-[80vh] w-[min(760px,calc(100vw-4rem))] max-w-none flex-col gap-0 p-0 sm:max-w-none"
        data-testid="article-draft-panel"
      >
        <div className="flex shrink-0 items-center gap-2 border-b border-border px-4 py-3">
          <div className="min-w-0 flex-1">
            <DialogTitle className="text-sm font-semibold">文章草稿</DialogTitle>
            <div className="mt-0.5 truncate text-[11px] text-muted-foreground" title={title}>
              {title} · 一次性草稿，关掉不保存
            </div>
          </div>
          {streaming ? (
            <button
              type="button"
              onClick={stop}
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
          {error ? (
            <div className="text-[13px] text-destructive">生成没成功：{error}</div>
          ) : (
            <>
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
              {streaming && (
                <div className="mt-3 flex items-center gap-1.5 text-[12px] text-muted-foreground">
                  <Loader2 className="h-3 w-3 animate-spin" />
                  正在按大纲成文…
                </div>
              )}
              {status === 'aborted' && (
                <div className="mt-3 text-[12px] text-muted-foreground">已停止，上面是已经写出的部分。</div>
              )}
            </>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
