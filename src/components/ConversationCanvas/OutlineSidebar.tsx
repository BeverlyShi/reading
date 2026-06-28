/**
 * OutlineSidebar — 左栏「写作大纲」子页面（BEV-268）
 *
 * 群岛结构的实时投影（派生视图，非生成物）：岛 = 章 / 顶层主题簇 = 节 / 子簇 = 子论点（压平 H3）。
 * 直接读 canvasStore 的 islands/clusters/nodes，useMemo(buildOutline) → store 一变即重算；
 * 本组件只在「大纲」tab 激活时挂载 → 没打开就不算（懒），打开期间画布变了自动刷新。
 *
 * 顶部「复制 Markdown」把当前大纲复制成标准 markdown。未归类簇仅顶部提示、不进正文。
 */

import { useMemo } from 'react';
import { Copy, AlertTriangle } from 'lucide-react';
import { toast } from 'sonner';
import { useCanvasStore } from '@/stores/canvasStore';
import { buildOutline, outlineToMarkdown, type OutlineChapter } from './canvasOutline';

const CN_NUM = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十'];
const chapterNo = (i: number): string => CN_NUM[i] ?? String(i + 1);

function ChapterBlock({ chapter, index }: { chapter: OutlineChapter; index: number }) {
  return (
    <div className="mb-3.5">
      <div className="px-1 py-0.5 text-[13.5px] font-bold text-foreground">
        {chapterNo(index)}、{chapter.title}
      </div>
      {chapter.items.map(it =>
        it.level === 2 ? (
          <div key={it.id} className="py-1 pl-4 text-[12.5px] font-medium text-foreground/90">
            <span className="mr-1.5 font-bold text-primary">·</span>{it.title}
          </div>
        ) : (
          <div key={it.id} className="py-0.5 pl-8 text-[12px] text-muted-foreground">
            <span className="mr-1.5 text-border">–</span>{it.title}
          </div>
        ),
      )}
    </div>
  );
}

export function OutlineSidebar() {
  const islands = useCanvasStore(s => s.islands);
  const clusters = useCanvasStore(s => s.clusters);
  const nodes = useCanvasStore(s => s.nodes);

  const outline = useMemo(() => buildOutline(islands, clusters, nodes), [islands, clusters, nodes]);
  const empty = outline.chapters.length === 0;

  const copyMarkdown = async () => {
    try {
      await navigator.clipboard.writeText(outlineToMarkdown(outline));
      toast.success('已复制 Markdown', { position: 'top-center' });
    } catch {
      toast.error('复制失败', { position: 'top-center' });
    }
  };

  return (
    <div className="h-full overflow-auto p-2.5">
      {/* 复制为 Markdown：列表右上角轻量图标按钮（头部条已去） */}
      {!empty && (
        <div className="flex justify-end pb-1">
          <button
            type="button"
            onClick={copyMarkdown}
            title="复制为 Markdown"
            className="grid h-7 w-7 place-items-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-primary"
          >
            <Copy className="h-[15px] w-[15px]" />
          </button>
        </div>
      )}

      <div>
        {outline.unassignedCount > 0 && (
          <div className="mb-2.5 flex items-start gap-1.5 rounded-lg border border-amber-300/60 bg-amber-50 px-2.5 py-1.5 text-[11px] leading-snug text-amber-700 dark:border-amber-700/40 dark:bg-amber-950/30 dark:text-amber-400">
            <AlertTriangle className="mt-px h-3 w-3 shrink-0" />
            <span>还有 {outline.unassignedCount} 个簇没归到任何岛，未计入大纲。</span>
          </div>
        )}

        {empty ? (
          <div className="px-3 py-10 text-center text-[12px] leading-relaxed text-muted-foreground/70">
            还没有岛。<br />在画布开启「群岛」模式整理一下，<br />大纲会自动浮现。
          </div>
        ) : (
          outline.chapters.map((ch, i) => <ChapterBlock key={ch.islandId} chapter={ch} index={i} />)
        )}
      </div>
    </div>
  );
}
