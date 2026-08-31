/**
 * WikiPage — wiki 页面的阅读与编辑（wiki 区域 · 批 1，版面见批 2b，所见即所得见编辑器批 1）
 *
 * 一屏两态：阅读（按页面类型分化的版面，见 WikiReadingView）与编辑。编辑态默认是所见即所得
 * （WikiEditor），另留一个「源码」逃生口切回纯 textarea；两边改的都是**正文**，页头（frontmatter）
 * 与文件末尾的空白由这里逐字节原样拼回——磁盘 markdown 是唯一事实源，没编辑过的字节不许动。
 * 保存走 wikiService.writeFile，Rust 侧顺手提交一次 git。
 * MVP 不做删除/重命名。有未保存改动时离开（返回 / 换文件）弹一次确认，确认后丢弃。
 * 文件可能被外部 agent 改写，所以窗口重新聚焦时重读一次——但编辑态一律不重读，绝不覆盖手上的编辑。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { ChevronLeft, Code2, Eye, Pencil, Save } from 'lucide-react';
import { markUserEdit } from '@/services/wiki/pageAttribution';
import { splitFrontmatter } from '@/services/wiki/frontmatter';
import { readFile, writeFile } from '@/services/wiki/wikiService';
import { useWikiStore } from '@/stores/wikiStore';
import { useWikiIndex } from '@/stores/wikiIndexStore';
import { buildNameIndex } from '@/services/wiki/pageView';
import { WikiEditor } from '@/components/wiki/WikiEditor';
import { WikiReadingView } from '@/components/wiki/WikiReadingView';
import { confirmDialog } from '@/lib/nativeDialog';
import { cn } from '@/lib/utils';

/**
 * 把整份文件切成「页头 + 正文 + 文末空白」三段：编辑器只碰中间那段，
 * 另外两段保存时原样拼回。body 一定是 text 的后缀，所以 head 直接按长度切就够。
 */
function splitEditable(text: string): { head: string; body: string; tail: string } {
  const { body } = splitFrontmatter(text);
  const head = text.slice(0, text.length - body.length);
  const tail = /\s*$/.exec(body)?.[0] ?? '';
  return { head, body: body.slice(0, body.length - tail.length), tail };
}

export function WikiPage({ rel, onBack, onOpenPage }: {
  rel: string;
  onBack: () => void;
  /** 正文里的 wiki 链接、元信息里的关联页都走它跳转 */
  onOpenPage: (rel: string) => void;
}) {
  const root = useWikiStore(s => s.root);
  // 编辑器的 NodeView 要靠它认 `[[链接]]`：与阅读态同一份索引，两态判断口径一致
  const { index } = useWikiIndex();
  const names = useMemo(() => buildNameIndex(index), [index]);
  const pageType = index.byRel.get(rel)?.type;
  const setDirty = useWikiStore(s => s.setDirty);
  const [content, setContent] = useState('');
  /** 正文草稿（不含页头、不含文末空白） */
  const [draft, setDraft] = useState('');
  const [editing, setEditing] = useState(false);
  const [source, setSource] = useState(false);
  // 所见即所得编辑器只在挂载时吃一次 body，换页面/切模式都靠这个 key 重建
  const [editorKey, setEditorKey] = useState(0);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const lastFocusReadAt = useRef(0);

  const { head, body, tail } = useMemo(() => splitEditable(content), [content]);
  // 存回磁盘的整份文件：页头与文末空白照旧，中间换成草稿
  const composed = head + draft.replace(/\s+$/, '') + tail;
  const dirty = editing && composed !== content;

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
        setDraft(splitEditable(text).body);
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
  // 编辑态 / 正在保存时直接不挂监听，手上的草稿永远优先（编辑器只在挂载时吃一次正文，
  // 底下把 content 换掉会和屏幕上的内容对不上）。
  useEffect(() => {
    if (!root || editing || saving) return;
    const onFocus = () => {
      const now = Date.now();
      if (now - lastFocusReadAt.current < 2000) return;
      lastFocusReadAt.current = now;
      readFile(root, rel)
        .then(text => { setContent(text); setDraft(splitEditable(text).body); })
        .catch(() => { /* 文件可能刚被外部删掉/改名，静默留住当前内容即可 */ });
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [root, rel, editing, saving]);

  const save = useCallback(async () => {
    if (!root || saving) return;
    setSaving(true);
    try {
      await writeFile(root, rel, composed);
      // 先落归属再让任何一次扫描发生：指纹得赶在 reconcile 前推到刚写下去的这一版，
      // 否则自己的保存会被对账当成外部 agent 改的（见 pageAttribution）
      await markUserEdit(root, rel, composed).catch(() => { /* 归属记不上不影响保存 */ });
      setContent(composed);
      setEditing(false);
      toast.success('已保存');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '保存失败，请重试');
    } finally {
      setSaving(false);
    }
  }, [root, rel, composed, saving]);

  // 确认框走 confirmDialog：WKWebView 的 window.confirm 永远返回假，会把用户卡在页面里
  const back = useCallback(async () => {
    if (dirty && !await confirmDialog('有未保存的修改，确定离开吗？')) return;
    onBack();
  }, [dirty, onBack]);

  const toggleEdit = useCallback(async () => {
    if (editing) {
      if (dirty && !await confirmDialog('有未保存的修改，确定放弃吗？')) return;
      setDraft(body);
      setEditing(false);
    } else {
      setDraft(body);
      setSource(false);
      setEditorKey(k => k + 1);
      setEditing(true);
    }
  }, [editing, dirty, body]);

  // 两种编辑模式共用同一份正文草稿，来回切带着未保存的改动
  const toggleSource = useCallback(() => {
    setSource(prev => {
      if (prev) setEditorKey(k => k + 1);
      return !prev;
    });
  }, []);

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
        {/* 源码是逃生口：所见即所得渲染不了或改不动的地方，切过去直接改正文原文 */}
        {editing && (
          <button
            onClick={toggleSource}
            title={source ? '回到所见即所得' : '改源码'}
            className={cn(
              'w-7 h-7 shrink-0 flex items-center justify-center rounded-md transition-colors',
              source
                ? 'bg-muted text-foreground'
                : 'text-muted-foreground/60 hover:bg-muted hover:text-foreground',
            )}
          >
            <Code2 className="h-3.5 w-3.5" />
          </button>
        )}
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
        ) : editing && source ? (
          <textarea
            value={draft}
            onChange={e => setDraft(e.target.value)}
            spellCheck={false}
            className="w-full h-full resize-none bg-background px-6 py-5 font-mono text-[13px] leading-relaxed text-foreground outline-none"
          />
        ) : editing ? (
          <WikiEditor
            key={editorKey}
            body={draft}
            onChange={setDraft}
            names={names}
            rel={rel}
            fromType={pageType}
            onOpenPage={onOpenPage}
          />
        ) : (
          <WikiReadingView
            rel={rel}
            content={content}
            onOpenPage={onOpenPage}
            // 审查里「撤销一条改动」会改写磁盘文件，新全文直接顶上来，省一次回读
            onContentChange={next => { setContent(next); setDraft(splitEditable(next).body); }}
          />
        )}
      </div>
    </div>
  );
}
