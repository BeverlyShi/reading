/**
 * DigestDocument.test.tsx — 速递文档：几种空状态、标题与 meta 行、只有用户动过手才自动保存并标「已编辑」、
 * MCP 写入事件后重读、「之后又来了新动态」、「在条目里看这一天」；审查：用户存盘记成用户写过、AI 重写后出批注、
 * 「全部撤销」写回快照、日期标签要的审查态推给 wikiIndexStore。编辑器换成 textarea 桩，审查行存内存。
 */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const fs = vi.hoisted(() => ({ files: new Map<string, string>() }));
vi.mock('@/services/wiki/wikiService', () => ({
  listTree: async () => [...fs.files.keys()].map(relPath => ({ relPath, name: relPath.split('/').pop()!, isDir: false })),
  readFile: async (_root: string, rel: string) => {
    const text = fs.files.get(rel);
    if (text === undefined) throw new Error('不存在');
    return text;
  },
  writeFile: vi.fn(async (_root: string, rel: string, content: string) => { fs.files.set(rel, content); }),
}));
vi.mock('@/stores/bookStore', () => ({
  useBookStore: Object.assign((select: (s: { books: never[] }) => unknown) => select({ books: [] }), { getState: () => ({ books: [] }) }),
}));
// 审查行（wiki_page_state）存内存：markUserEdit 记成用户写过并推快照，saveSnapshot 只动快照
const review = vi.hoisted(() => ({ rows: new Map<string, { snapshot: string; edited: boolean }>() }));
vi.mock('@/services/wiki/pageAttribution', async importOriginal => ({
  ...(await importOriginal<typeof import('@/services/wiki/pageAttribution')>()),
  markUserEdit: vi.fn(async (_root: string, rel: string, content: string) => { review.rows.set(rel, { snapshot: content, edited: true }); }),
}));
vi.mock('@/services/wiki/reviewEngine', async importOriginal => ({
  ...(await importOriginal<typeof import('@/services/wiki/reviewEngine')>()),
  getReviewRow: async (_root: string, rel: string) => {
    const row = review.rows.get(rel);
    return row ? { rel, reviewSnapshot: row.snapshot, reviewedAt: 1, editedByUser: row.edited } : null;
  },
  saveSnapshot: async (_root: string, rel: string, snapshot: string) => {
    review.rows.set(rel, { snapshot, edited: review.rows.get(rel)?.edited ?? false });
  },
  markReviewed: async (_root: string, rel: string, content: string) => {
    review.rows.set(rel, { snapshot: content, edited: true });
  },
}));
vi.mock('@/components/wiki/WikiEditor', () => ({
  // 批注态（liveReview）时编辑器桩只出列头与「全部保留」：标记与批注卡画在真编辑器里，见 ReviewMargin 的测试
  WikiEditor: ({ body, onChange, liveReview }: { body: string; onChange: (md: string) => void; liveReview?: { snapshot: unknown[]; onAcceptAll: () => void } }) => (
    <>
      {liveReview && (
        <div data-live-review={liveReview.snapshot.length}>
          <span>有 AI 改动待确认</span>
          <button type="button" onClick={liveReview.onAcceptAll}>全部保留</button>
        </div>
      )}
      <textarea aria-label="正文" defaultValue={body} onChange={e => onChange(e.target.value)} />
    </>
  ),
}));

import { useInboxStore } from '@/stores/inboxStore';
import { useWikiIndexStore } from '@/stores/wikiIndexStore';
import { useWikiStore } from '@/stores/wikiStore';
import { localDate } from '@/services/digest/digestFile';
import { ChangeBus } from '@reading/core/api';
import { __setApiForTests } from '@/services/api';
import { DigestDocument } from '../DigestDocument';

const head = (edited = false) => `---\nkind: digest\nwindow_end: 2026-10-09T00:00:00.000Z\ngenerated_at: 2026-10-09T00:03:00.000Z\nedited_by_user: ${edited}\n---\n`;

function renderDoc(date: string, dates: string[], extra: Partial<Parameters<typeof DigestDocument>[0]> = {}) {
  const props = {
    root: '/w', date, dates, names: new Map(), onFocusIn: vi.fn(), onOpenPage: vi.fn(),
    onPickDate: vi.fn(), onStart: vi.fn(), onShowItems: vi.fn(), ...extra,
  };
  return { props, ...render(<DigestDocument {...props} />) };
}

beforeEach(() => {
  __setApiForTests(null);
  fs.files.clear();
  review.rows.clear();
  useInboxStore.setState({ items: [] });
  useWikiStore.setState({ root: '/w' });
  useWikiIndexStore.setState({ reviewStates: new Map() });
});

describe('空状态', () => {
  it('从没生成过：一行说明 +「开启」', async () => {
    const { props } = renderDoc(localDate(), []);
    expect(await screen.findByText('每天自动总结订阅里的更新')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '开启' }));
    expect(props.onStart).toHaveBeenCalled();
  });

  it('今天还没生成：指向最近一份', async () => {
    const { props } = renderDoc(localDate(), ['2026-10-01', '2026-10-03']);
    expect(await screen.findByText('今天的速递还没生成')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /看 10月3日 的速递/ }));
    expect(props.onPickDate).toHaveBeenCalledWith('2026-10-03');
  });

  it('往期没生成的一天', async () => {
    renderDoc('2026-10-02', ['2026-10-01']);
    expect(await screen.findByText('这一天没有生成速递')).toBeInTheDocument();
  });
});

describe('有速递', () => {
  beforeEach(() => { fs.files.set('digests/2026-10-09.md', `${head()}今天的重点。\n`); });

  it('标题 + meta 行；挂载后不改不存；用户改了才存并标已编辑', async () => {
    renderDoc('2026-10-09', ['2026-10-09']);
    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('10月9日 信息速递');
    const editor = await screen.findByRole('textbox', { name: '正文' });
    expect(document.querySelector('[data-digest-meta]')).toHaveTextContent(/信息速递 · \d{2}:\d{2} 生成 · 已保存/);

    // 没动过手的 onChange（编辑器规整正文）不算编辑
    fireEvent.change(editor, { target: { value: '规整后的正文' } });
    await new Promise(r => setTimeout(r, 900));
    expect(fs.files.get('digests/2026-10-09.md')).toContain('edited_by_user: false');

    fireEvent.keyDown(editor, { key: 'a' });
    fireEvent.change(editor, { target: { value: '我改过了' } });
    await waitFor(() => expect(fs.files.get('digests/2026-10-09.md')).toContain('edited_by_user: true'), { timeout: 2000 });
    expect(fs.files.get('digests/2026-10-09.md')).toContain('我改过了');
    await waitFor(() => expect(document.querySelector('[data-digest-meta]')).toHaveTextContent('已编辑'));
  });

  it('MCP 写了这一天（digest 变更）：没有没存的改动就重读', async () => {
    const bus = new ChangeBus('test');
    __setApiForTests({ call: () => Promise.reject(new Error('unused')), onChange: h => bus.subscribe(h) });
    renderDoc('2026-10-09', ['2026-10-09']);
    expect(await screen.findByRole('textbox', { name: '正文' })).toHaveValue('今天的重点。\n');
    fs.files.set('digests/2026-10-09.md', `${head()}重跑后的速递。\n`);
    act(() => { bus.publish('agent', 1, [{ entity: 'digest', op: 'upsert', key: '2026-10-09' }]); });
    await waitFor(() => expect(screen.getByRole('textbox', { name: '正文' })).toHaveValue('重跑后的速递。\n'));
  });

  it('窗口截止之后又到了没删的条目：提示下次带上；「在条目里看这一天」', async () => {
    useInboxStore.setState({
      items: [{ id: 'x', feedId: 'f', guid: 'g', title: 't', link: null, summary: null, contentHtml: null,
        publishedAt: null, fetchedAt: Date.parse('2026-10-09T05:00:00.000Z'), status: 'unseen', savedBookId: null }],
    });
    const { props } = renderDoc('2026-10-09', ['2026-10-09']);
    expect(await screen.findByText('之后又来了新动态，下次生成会一并带上')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /在条目里看这一天/ }));
    expect(props.onShowItems).toHaveBeenCalledWith('2026-10-09');
  });
});

describe('审查：用户改过的速递被 AI 重写', () => {
  const REL = 'digests/2026-10-09.md';
  const mine = `${head(true)}我写的第一段。\n\n## AI科技\n我写的第二段。\n`;
  const ai = `${head(true)}AI 重写的第一段。\n\n## AI科技\n我写的第二段。\n`;

  it('用户存盘：记成用户写过、快照就是存下去的全文，不出批注', async () => {
    fs.files.set(REL, `${head()}今天的重点。\n`);
    renderDoc('2026-10-09', ['2026-10-09']);
    const editor = await screen.findByRole('textbox', { name: '正文' });
    fireEvent.keyDown(editor, { key: 'a' });
    fireEvent.change(editor, { target: { value: '我改过了' } });
    await waitFor(() => expect(review.rows.get(REL)).toEqual({ snapshot: fs.files.get(REL), edited: true }), { timeout: 2000 });
    expect(screen.queryByText('有 AI 改动待确认')).not.toBeInTheDocument();
  });

  it('打开时磁盘与快照不同：编辑器进批注态（照常可写），审查态推给日期标签；「全部保留」快照对齐磁盘', async () => {
    review.rows.set(REL, { snapshot: mine, edited: true });
    fs.files.set(REL, ai);
    renderDoc('2026-10-09', ['2026-10-09']);
    expect(await screen.findByText('有 AI 改动待确认')).toBeInTheDocument();
    // 批注态下正文仍是常驻编辑器
    expect(screen.getByRole('textbox', { name: '正文' })).toBeInTheDocument();
    // 审查态是渲染后在 effect 里推给 store 的：批注先画出来、effect 稍后才跑（CI 机器忙时能差出一拍），等它落定
    await waitFor(() => expect(useWikiIndexStore.getState().reviewStates.get(REL)).toBe('dirty'));

    fireEvent.click(screen.getByRole('button', { name: '全部保留' }));
    await waitFor(() => expect(review.rows.get(REL)?.snapshot).toBe(ai));
    expect(fs.files.get(REL)).toBe(ai);
    await waitFor(() => expect(screen.queryByText('有 AI 改动待确认')).not.toBeInTheDocument());
    expect(useWikiIndexStore.getState().reviewStates.get(REL)).toBe('clean');
  });

  it('用户没改过（没有审查行）：AI 重写不出批注', async () => {
    fs.files.set(REL, ai);
    renderDoc('2026-10-09', ['2026-10-09']);
    expect(await screen.findByRole('textbox', { name: '正文' })).toBeInTheDocument();
    expect(screen.queryByText('有 AI 改动待确认')).not.toBeInTheDocument();
  });
});
