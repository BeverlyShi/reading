/**
 * WikiPage — wiki 页面的阅读与编辑（wiki 区域 · 批 1）
 *
 * 一屏两态：预览（react-markdown，与对话气泡同一套渲染配置）与编辑（纯 textarea）。
 * 保存走 wikiService.writeFile，Rust 侧顺手提交一次 git。MVP 不做删除/重命名/富文本。
 * 有未保存改动时离开（返回 / 换文件）弹一次确认，确认后丢弃。
 * 文件可能被外部 agent 改写，所以窗口重新聚焦时重读一次——但只在没有未保存改动时，绝不覆盖手上的编辑。
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { ChevronLeft, Eye, Pencil, Save } from 'lucide-react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkCjkFriendly from 'remark-cjk-friendly/parseOnly';
import remarkCjkFriendlyGfmStrikethrough from 'remark-cjk-friendly-gfm-strikethrough/parseOnly';
import { readFile, writeFile } from '@/services/wiki/wikiService';
import { useWikiStore } from '@/stores/wikiStore';
import { confirmDialog } from '@/lib/nativeDialog';
import { cn } from '@/lib/utils';

export function WikiPage({ rel, onBack }: {
  rel: string;
  onBack: () => void;
}) {
  const root = useWikiStore(s => s.root);
  const setDirty = useWikiStore(s => s.setDirty);
  const [content, setContent] = useState('');
  const [draft, setDraft] = useState('');
  const [editing, setEditing] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const lastFocusReadAt = useRef(0);

  const dirty = editing && draft !== content;

  // 未保存标记同步给 store：侧栏点别的文件时由外壳拿它弹确认（组件外的导航拦不住）
  useEffect(() => {
    setDirty(dirty);
    return () => setDirty(false);
  }, [dirty, setDirty]);

  // 换文件（rel 变）= 整页重读；正在编辑的草稿由 App 侧的离开确认负责，这里只跟着最新的 rel 走
  useEffect(() => {
    let alive = true;
    if (!root) { setLoading(false); setError('尚未选择 Wiki 目录'); return; }
    setLoading(true);
    setError(null);
    readFile(root, rel)
      .then(text => {
        if (!alive) return;
        setContent(text);
        setDraft(text);
        setEditing(false);
      })
      .catch((e: unknown) => {
        if (!alive) return;
        setError(e instanceof Error ? e.message : '读取失败');
      })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [root, rel]);

  // 窗口重新聚焦时重读磁盘（2 秒内不重复读）：外部 agent 刚改完的内容切回来就能看见。
  // 有未保存改动 / 正在保存时直接不挂监听，手上的草稿永远优先。
  useEffect(() => {
    if (!root || dirty || saving) return;
    const onFocus = () => {
      const now = Date.now();
      if (now - lastFocusReadAt.current < 2000) return;
      lastFocusReadAt.current = now;
      readFile(root, rel)
        .then(text => { setContent(text); setDraft(text); })
        .catch(() => { /* 文件可能刚被外部删掉/改名，静默留住当前内容即可 */ });
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [root, rel, dirty, saving]);

  const save = useCallback(async () => {
    if (!root || saving) return;
    setSaving(true);
    try {
      await writeFile(root, rel, draft);
      setContent(draft);
      setEditing(false);
      toast.success('已保存');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '保存失败，请重试');
    } finally {
      setSaving(false);
    }
  }, [root, rel, draft, saving]);

  // 确认框走 confirmDialog：WKWebView 的 window.confirm 永远返回假，会把用户卡在页面里
  const back = useCallback(async () => {
    if (dirty && !await confirmDialog('有未保存的修改，确定离开吗？')) return;
    onBack();
  }, [dirty, onBack]);

  const toggleEdit = useCallback(async () => {
    if (editing) {
      if (dirty && !await confirmDialog('有未保存的修改，确定放弃吗？')) return;
      setDraft(content);
      setEditing(false);
    } else {
      setDraft(content);
      setEditing(true);
    }
  }, [editing, dirty, content]);

  return (
    <div className="flex flex-col h-full bg-background">
      {/* 顶栏：返回 + 文件名 + 编辑/预览 + 保存。pt-4 让开 macOS overlay 标题栏那条 */}
      <div
        data-tauri-drag-region
        className="flex items-center gap-2 h-12 shrink-0 px-3 pt-4 border-b border-border"
      >
        <button
          onClick={() => void back()}
          title="返回"
          className="w-7 h-7 shrink-0 flex items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
        >
          <ChevronLeft className="h-4 w-4" />
        </button>
        <div className="flex-1 min-w-0 text-sm font-semibold truncate" title={rel}>{rel}</div>
        <button
          onClick={() => void toggleEdit()}
          title={editing ? '预览' : '编辑'}
          className="h-7 px-2 shrink-0 inline-flex items-center gap-1 rounded-md text-xs text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
        >
          {editing ? <Eye className="h-3.5 w-3.5" /> : <Pencil className="h-3.5 w-3.5" />}
          {editing ? '预览' : '编辑'}
        </button>
        <button
          onClick={() => void save()}
          disabled={!dirty || saving}
          title="保存（并记入 git 历史）"
          className={cn(
            'h-7 px-2 shrink-0 inline-flex items-center gap-1 rounded-md text-xs transition-colors',
            dirty && !saving
              ? 'text-primary hover:bg-primary/10'
              : 'text-muted-foreground/50 cursor-not-allowed',
          )}
        >
          <Save className="h-3.5 w-3.5" />
          {saving ? '保存中' : '保存'}
        </button>
      </div>

      <div className="flex-1 min-h-0 overflow-hidden">
        {loading ? (
          <div className="h-full flex items-center justify-center text-sm text-muted-foreground">读取中…</div>
        ) : error ? (
          <div className="h-full flex items-center justify-center text-sm text-muted-foreground">{error}</div>
        ) : editing ? (
          <textarea
            value={draft}
            onChange={e => setDraft(e.target.value)}
            spellCheck={false}
            className="w-full h-full resize-none bg-background px-6 py-5 font-mono text-[13px] leading-relaxed text-foreground outline-none"
          />
        ) : (
          <div className="h-full overflow-y-auto px-6 py-5">
            <div className="prose prose-sm prose-neutral max-w-[720px] mx-auto
                            [&>ul]:pl-4 [&>ol]:pl-4">
              {/* 渲染配置与对话气泡同源（见 MessageBubble）：cjk-friendly 两枚必须排在 gfm 之后，
                  否则 `**「小标题」**` 紧贴汉字时强调不生效，裸显成一串星号。
                  wiki 内容是本地文件、不含模型输出的原始 HTML，故不挂 rehypeRaw/sanitize。 */}
              <ReactMarkdown
                remarkPlugins={[remarkGfm, remarkCjkFriendly, remarkCjkFriendlyGfmStrikethrough]}
                components={{
                  code: ({ children }) => (
                    <code className="bg-muted rounded px-1 py-0.5 text-[12px] font-mono">{children}</code>
                  ),
                  pre: ({ children }) => (
                    <pre className="not-prose my-3 overflow-x-auto rounded-lg border border-border/70 bg-foreground/[0.04] px-3 py-2.5 text-[12px] leading-relaxed text-foreground/85 font-mono [&_code]:bg-transparent [&_code]:p-0 [&_code]:text-inherit">
                      {children}
                    </pre>
                  ),
                  table: ({ children }) => (
                    <div className="not-prose my-3 overflow-hidden rounded-lg border border-border/70">
                      <div className="overflow-x-auto">
                        <table className="w-full border-collapse text-[13px]">{children}</table>
                      </div>
                    </div>
                  ),
                  thead: ({ children }) => <thead className="bg-foreground/[0.04]">{children}</thead>,
                  th: ({ children }) => (
                    <th className="text-left font-semibold text-foreground px-3 py-2 border-b border-border whitespace-nowrap">{children}</th>
                  ),
                  td: ({ children }) => (
                    <td className="px-3 py-2 border-b border-border/50 align-top">{children}</td>
                  ),
                }}
              >
                {content}
              </ReactMarkdown>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
