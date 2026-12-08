/**
 * PdfPage — 连续滚动里的一页：一张位图（后台线程画好的）+ 一层叠加层（选区、查找命中的色块）。
 *
 * 显示尺寸（width / height）每帧都可能变（拖宽窄、面板开合）：位图靠 CSS 拉伸、叠加层靠 CSS 缩放跟上，不重画；
 * 只有 renderScale 变了（阅读器在尺寸停下来之后才改它）才重新要一张清晰的图。所以界面线程上没有画页的活。
 *
 * 没有 DOM 文字层：划选是阅读器按字形坐标自己算的（pdfPageText），这里只把算好的字区间画成矩形。
 * 选区只传两个数字（selStart / selEnd），拖选时只有选区真变了的那一两页重渲。
 */

import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { PdfCancelled, type PdfDocHandle } from '@/services/pdf/pdfiumClient';
import { NoteMarkerRows, type NoteMarkerRow } from '@/components/ArticleReader/NoteMarkers';
import { buildPageText, findInPage, rectsFor, type PdfPageText, type PdfRect } from './pdfPageText';
import { resolveHighlight, type PdfHighlightItem } from './pdfHighlights';

interface PdfPageProps {
  doc: PdfDocHandle;
  /** 从 0 起 */
  index: number;
  top: number;
  width: number;
  height: number;
  /** 显示倍数（CSS 像素 / PDF 点）：叠加层按它缩放 */
  scale: number;
  /** 画图用的倍数（已乘屏幕倍数、封过顶）；尺寸停下来才变 */
  renderScale: number;
  priority: number;
  /** 同一本书各页的字（排好行的）：页挂上又卸掉不用再抽，阅读器划选时也从这里读 */
  textCache: Map<number, PdfPageText>;
  /** 这一页被选中的字区间 [selStart, selEnd)；没选中给 -1 */
  selStart: number;
  selEnd: number;
  /** 文档内查找的词：页里命中的地方标出来 */
  findQuery?: string;
  /** 跳到一段字后闪一下的字区间（-1 不闪） */
  flashStart?: number;
  flashEnd?: number;
  /** 落在这一页的高亮（跨页的在每页都有）；阅读器按页分好组，没变就是同一个数组 */
  highlights: readonly PdfHighlightItem[];
  /** 点页边的笔记标记 */
  onNoteOpen?: (id: string) => void;
  /** 笔记卡片开着时不出悬停预览 */
  suppressNotePreview?: boolean;
}

/** 同一行的判定：两条笔记第一行的顶差不到这么多（CSS 像素） */
const SAME_ROW_PX = 6;

function Rects({ rects, className }: { rects: PdfRect[]; className: string }) {
  return (
    <>
      {rects.map((r, i) => (
        <div key={i} className={className} style={{ left: r.x, top: r.y, width: r.w, height: r.h }} />
      ))}
    </>
  );
}

interface DrawnHighlight {
  item: PdfHighlightItem;
  rects: PdfRect[];
}

export const PdfPage = memo(function PdfPage({
  doc, index, top, width, height, scale, renderScale, priority, textCache,
  selStart, selEnd, findQuery, flashStart = -1, flashEnd = -1,
  highlights, onNoteOpen, suppressNotePreview = false,
}: PdfPageProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [painted, setPainted] = useState(false);
  const [text, setText] = useState<PdfPageText | null>(() => textCache.get(index) ?? null);
  const pageNum = index + 1;
  const size = doc.pages[index];

  // 位图：倍数变了才重要一张；新图到之前旧图被 CSS 拉着先顶着
  useEffect(() => {
    const req = doc.render(index, renderScale, priority);
    let alive = true;
    req.promise.then(bitmap => {
      const canvas = canvasRef.current;
      if (!alive || !canvas) { bitmap.close(); return; }
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const ctx = canvas.getContext('bitmaprenderer');
      if (ctx) ctx.transferFromImageBitmap(bitmap);
      else bitmap.close();
      setPainted(true);
    }, error => {
      if (!(error instanceof PdfCancelled)) console.warn(`[pdf] page ${pageNum} render failed:`, error);
    });
    return () => { alive = false; req.cancel(); };
    // priority 只影响排队先后，变了不必重画
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc, index, renderScale]);

  // 字：每页抽一次（后台线程），排好行放进缓存
  useEffect(() => {
    const cached = textCache.get(index);
    if (cached) { setText(cached); return; }
    const req = doc.text(index, priority + 1);
    let alive = true;
    req.promise.then(glyphs => {
      const built = buildPageText(glyphs);
      textCache.set(index, built);
      if (alive) setText(built);
    }, () => { /* 撤掉或抽不出字（扫描页）：这页不能划选 */ });
    return () => { alive = false; req.cancel(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc, index, textCache]);

  const selRects = useMemo(
    () => (text && selStart >= 0 && selEnd > selStart ? rectsFor(text, selStart, selEnd) : []),
    [text, selStart, selEnd],
  );
  const findRects = useMemo(() => {
    if (!text || !findQuery?.trim()) return [];
    return findInPage(text, findQuery).flatMap(([s, e]) => rectsFor(text, s, e));
  }, [text, findQuery]);
  // 高亮：落回这一页的字，每处一组矩形（跨页的只画落在这页的那段）
  const drawn = useMemo<DrawnHighlight[]>(() => {
    if (!text || highlights.length === 0) return [];
    const out: DrawnHighlight[] = [];
    for (const item of highlights) {
      const spans = resolveHighlight(item, page => (page === index ? text : textCache.get(page)));
      const span = spans?.find(s => s.page === index);
      if (span) out.push({ item, rects: rectsFor(text, span.start, span.end) });
    }
    return out;
  }, [text, highlights, index, textCache]);
  // 页边笔记标记：写过笔记的高亮，在它第一行的高度上
  const noteRows = useMemo<NoteMarkerRow[]>(() => {
    const rows: NoteMarkerRow[] = [];
    for (const { item, rects } of drawn) {
      if (!item.note || rects.length === 0) continue;
      const y = rects[0].y * scale;
      const row = rows.find(r => Math.abs(r.top - y) < SAME_ROW_PX);
      if (row) row.ids.push(item.id);
      else rows.push({ top: y, ids: [item.id] });
    }
    return rows;
  }, [drawn, scale]);
  const flashRects = useMemo(
    () => (text && flashStart >= 0 && flashEnd > flashStart ? rectsFor(text, flashStart, flashEnd) : []),
    [text, flashStart, flashEnd],
  );

  return (
    <div
      id={`pdf-page-${pageNum}`}
      data-pdf-page={pageNum}
      className="absolute left-1/2 overflow-hidden bg-background shadow-md"
      style={{ top, width, height, marginLeft: -width / 2 }}
    >
      <canvas ref={canvasRef} className="block size-full" style={painted ? undefined : { visibility: 'hidden' }} />
      <div
        className="pdf-overlay"
        style={{ width: size.width, height: size.height, transform: `scale(${scale})` }}
      >
        {drawn.map(({ item, rects }) => (
          <Rects key={item.id} rects={rects} className={`pdf-hl pdf-hl-${item.color}${item.note ? ' pdf-hl-note' : ''}`} />
        ))}
        <Rects rects={findRects} className="pdf-find" />
        <Rects rects={flashRects} className="pdf-flash" />
        <Rects rects={selRects} className="pdf-sel" />
      </div>
      {onNoteOpen && noteRows.length > 0 && (
        <NoteMarkerRows
          rows={noteRows}
          noteOf={id => highlights.find(h => h.id === id)?.note ?? ''}
          suppressPreview={suppressNotePreview}
          onOpen={onNoteOpen}
        />
      )}
    </div>
  );
});
