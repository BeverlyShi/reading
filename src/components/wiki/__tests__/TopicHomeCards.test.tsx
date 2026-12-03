import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import type { RelationMap, RelationMapNode, RelationMapNodeType } from '@/services/wiki/relationMapTypes';
import type { WikiPage } from '@/services/wiki/wikiIndex';
import type { Book } from '@/types/book';
import { usePhotoStore } from '@/stores/photoStore';
import { TopicHomeCards } from '../TopicHomeCards';

vi.mock('@/services/photoService', () => ({
  albumSummary: vi.fn(async (ids: string[]) => Object.fromEntries(ids.map(id => [id, { count: 0, from: null, to: null, coverThumbs: [] }]))),
  photoUrl: (path: string) => `asset://${path}`,
}));

const transcribe = vi.hoisted(() => ({
  ids: new Set<string>(),
  progress: {} as Record<string, { percent: number }>,
  errors: {} as Record<string, string>,
}));
vi.mock('@/stores/bookStore', () => ({
  useBookStore: (selector: (state: unknown) => unknown) => selector({
    books: [], transcribingIds: transcribe.ids, transcribeProgress: transcribe.progress, transcribeErrors: transcribe.errors,
  }),
}));

const TOPIC = 'questions/主题.md';
const NOW = new Date(2026, 9, 28, 12).getTime();
const DAY = 24 * 60 * 60 * 1000;

const book = (id: string, format: Book['format'], at: number): Book => ({
  id, title: `书 ${id}`, filePath: `/books/${id}`, author: '', language: '', format, toc: [], createdAt: at,
  lastOpenedAt: at, topicId: null, topicSource: 'ai', firstOpenedAt: null,
} as Book);

/** 主题框住的一个节点：原文挂 includes 线，页面同理 */
function node(id: string, type: RelationMapNodeType, extra: Partial<RelationMapNode> = {}): RelationMapNode {
  return { id, type, title: id, summary: '', available: true, outputCitations: 0, ...extra };
}
function page(rel: string, type: RelationMapNodeType, mtimeMs: number): RelationMapNode {
  return node(`page:${rel}`, type, { title: rel.replace(/^.*\/|\.md$/g, ''), page: { rel, mtimeMs } as WikiPage });
}

function fixture({ summaries = 0, docs = 0, media = 0, photos = 0, parts = 0 } = {}) {
  const books: Book[] = [];
  const members: RelationMapNode[] = [];
  for (let i = 0; i < summaries; i++) members.push(page(`输出/总结${i}.md`, 'output', NOW - i * 60_000));
  for (let i = 0; i < docs; i++) books.push(book(`d${i}`, 'article', NOW - (i + 1) * DAY));
  for (let i = 0; i < media; i++) books.push(book(`m${i}`, 'transcript', NOW - 5 * DAY));
  for (let i = 0; i < photos; i++) books.push(book(`p${i}`, 'photos', NOW - i * DAY));
  for (const b of books) members.push(node(`book:${b.id}`, 'book', { bookId: b.id, bookFormat: b.format, title: b.title }));
  for (let i = 0; i < parts; i++) members.push(page(`excerpts/摘录${i}.md`, 'excerpt', NOW));
  const topic = node(`page:${TOPIC}`, 'question');
  const graph: RelationMap = {
    nodes: [topic, ...members],
    // 摘录跟着原文进主题框：挂在第一份文档上
    edges: members.map(member => (member.type === 'excerpt' ? {
      id: `${member.id}->book:d0`, source: member.id, target: 'book:d0',
      relations: [{ source: member.id, target: 'book:d0', kind: 'book' as const }],
    } : {
      id: `${topic.id}->${member.id}`, source: topic.id, target: member.id,
      relations: [{ source: topic.id, target: member.id, kind: 'includes' as const }],
    })),
  };
  return { graph, books };
}

function renderCards(counts: Parameters<typeof fixture>[0], extra: Partial<React.ComponentProps<typeof TopicHomeCards>> = {}) {
  const { graph, books } = fixture(counts);
  const handlers = { onOpen: vi.fn(), onViewAll: vi.fn(), onRenameAlbum: vi.fn(async () => {}) };
  render(<TopicHomeCards topic={{ rel: TOPIC }} graph={graph} books={books} {...handlers} {...extra} />);
  return handlers;
}

const cards = () => [...document.querySelectorAll<HTMLElement>('[data-topic-home-cards] section')]
  .map(section => section.getAttribute('aria-label'));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  usePhotoStore.setState({ summaries: {} });
});
afterEach(() => { vi.useRealTimers(); });

describe('TopicHomeCards', () => {
  it('音视频行尾：日期后跟提取文字的状态，转写中带百分比', () => {
    const { graph, books } = fixture({ media: 3 });
    books[0].transcriptReady = true;
    transcribe.ids = new Set(['m1']);
    transcribe.progress = { m1: { percent: 35.4 } };
    transcribe.errors = { m2: '网络断了' };
    render(<TopicHomeCards topic={{ rel: TOPIC }} graph={graph} books={books} onOpen={vi.fn()} onViewAll={vi.fn()} onRenameAlbum={vi.fn(async () => {})} />);
    const card = screen.getByRole('region', { name: '音视频' });
    const row = (title: string) => within(card).getByRole('button', { name: new RegExp(title) });
    expect(row('书 m0')).toHaveTextContent('10月23日 · 已转写');
    expect(row('书 m1')).toHaveTextContent('转写中 35%');
    expect(row('书 m2')).toHaveTextContent('转写失败');
    transcribe.ids = new Set();
    transcribe.progress = {};
    transcribe.errors = {};
  });

  it('五类都有：卡片按 页面 → 文档 → 音视频 → 照片集 → 摘录 排，整行 / 半行各归各位', () => {
    renderCards({ summaries: 2, docs: 2, media: 1, photos: 1, parts: 1 });
    expect(cards()).toEqual(['页面', '文档', '音视频', '照片集', '摘录']);
    for (const name of ['照片集', '摘录']) expect(screen.getByRole('region', { name })).toHaveClass('col-span-full');
    for (const name of ['页面', '文档', '音视频']) expect(screen.getByRole('region', { name })).not.toHaveClass('col-span-full');
  });

  it('条数上限：整行卡最多 8 条、半行卡最多 5 条', () => {
    renderCards({ summaries: 7, docs: 7, parts: 10 });
    expect(within(screen.getByRole('region', { name: '摘录' })).getAllByRole('button', { name: /^摘录\d/ })).toHaveLength(8);
    expect(within(screen.getByRole('region', { name: '页面' })).getAllByRole('button', { name: /^总结\d/ })).toHaveLength(5);
    expect(within(screen.getByRole('region', { name: '文档' })).getAllByRole('button', { name: /^书 d/ })).toHaveLength(5);
  });

  it('空类不出卡；元信息写今天 / 昨天，摘录前面带类型', () => {
    renderCards({ summaries: 1, docs: 1, parts: 1 });
    expect(cards()).toEqual(['页面', '文档', '摘录']);
    expect(within(screen.getByRole('region', { name: '页面' })).getByText('今天')).toBeInTheDocument();
    expect(within(screen.getByRole('region', { name: '文档' })).getByText('昨天')).toBeInTheDocument();
    expect(within(screen.getByRole('region', { name: '摘录' })).getByText('摘录 · 今天')).toBeInTheDocument();
  });

  it('五类都空：只有标题行与提示，不出卡', () => {
    renderCards({});
    expect(cards()).toEqual([]);
    expect(screen.getByText('还没有资料，点「导入」或「新建」开始')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '全部资料' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '导入' })).toBeInTheDocument();
  });

  it('「全部资料」与各卡「查看全部」回调带分类', () => {
    const handlers = renderCards({ summaries: 1, media: 1, photos: 1 });
    fireEvent.click(screen.getByRole('button', { name: '全部资料' }));
    fireEvent.click(within(screen.getByRole('region', { name: '音视频' })).getByRole('button', { name: '查看全部' }));
    fireEvent.click(within(screen.getByRole('region', { name: '照片集' })).getByRole('button', { name: '查看全部' }));
    expect(handlers.onViewAll.mock.calls).toEqual([['all'], ['media'], ['photos']]);
  });

  it('点行把这一条交给 onOpen；刚导入的原文那一行闪一下', () => {
    const handlers = renderCards({ summaries: 1, docs: 2 }, { freshIds: new Set(['d1']) });
    fireEvent.click(screen.getByRole('button', { name: /^总结0/ }));
    expect(handlers.onOpen).toHaveBeenLastCalledWith(expect.objectContaining({ rel: '输出/总结0.md', type: 'output' }));
    const fresh = screen.getByRole('button', { name: /^书 d1/ });
    expect(fresh).toHaveClass('topic-home-flash');
    expect(screen.getByRole('button', { name: /^书 d0/ })).not.toHaveClass('topic-home-flash');
    fireEvent.click(fresh);
    expect(handlers.onOpen).toHaveBeenLastCalledWith(expect.objectContaining({ bookId: 'd1', type: 'book' }));
  });

  it('照片集卡最多铺 4 个文件夹，另有新建卡', () => {
    renderCards({ photos: 6 }, { onCreateAlbum: vi.fn(async () => null) });
    const section = screen.getByRole('region', { name: '照片集' });
    expect(section.querySelectorAll('[data-album-id]')).toHaveLength(4);
    expect(within(section).getByRole('button', { name: '新建照片集' })).toBeInTheDocument();
  });
});
