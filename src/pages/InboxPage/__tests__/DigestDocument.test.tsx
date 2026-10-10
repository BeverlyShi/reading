/**
 * DigestDocument.test.tsx — 速递文档：几种空状态、标题与 meta 行、只有用户动过手才自动保存并标「已编辑」、
 * MCP 写入事件后重读、「之后又来了新动态」、「在条目里看这一天」。编辑器换成 textarea 桩。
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
vi.mock('@/components/wiki/WikiEditor', () => ({
  WikiEditor: ({ body, onChange }: { body: string; onChange: (md: string) => void }) => (
    <textarea aria-label="正文" defaultValue={body} onChange={e => onChange(e.target.value)} />
  ),
}));

import { useInboxStore } from '@/stores/inboxStore';
import { DIGEST_WRITTEN_EVENT, localDate } from '@/services/digest/digestFile';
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
  fs.files.clear();
  useInboxStore.setState({ items: [] });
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
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('10月9日 信息速递');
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

  it('MCP 写了这一天：没有没存的改动就重读', async () => {
    renderDoc('2026-10-09', ['2026-10-09']);
    expect(await screen.findByRole('textbox', { name: '正文' })).toHaveValue('今天的重点。\n');
    fs.files.set('digests/2026-10-09.md', `${head()}重跑后的速递。\n`);
    act(() => { window.dispatchEvent(new CustomEvent(DIGEST_WRITTEN_EVENT, { detail: { date: '2026-10-09' } })); });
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
