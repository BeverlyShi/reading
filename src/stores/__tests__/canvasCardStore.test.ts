/**
 * canvasCardStore.test.ts — 画布写作卡片内存层（卡片引用与关联卡 · 批 1）
 *
 * 库层（cardDocs.ts）换成记账用的假件：本层只负责内存那份即时更新与弹出态的状态机，
 * 落库参数对不对由 canvasCardDocs.test.ts 管。覆盖：
 *   AC-toggle：同一张弹出卡再点一次 = 关闭；点另一张 = 换链（返回栈清空）。
 *   AC-换卡 + 返回：弹出卡里点引用压栈换卡，返回逐级出栈，栈空再返回就关掉。
 *   AC-删卡清弹出：删的是弹出卡 / 源卡 / 栈里的卡都要把弹出关掉，删别的卡不受影响。
 *   AC-收起：内存即时改，带落点时坐标一起改，并落库。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { CardDoc } from '@/services/canvas/cardDocs';
import type { CanvasScope } from '@/services/canvas/types';

const collapsedCalls: Array<[string, boolean, { x: number; y: number } | undefined]> = [];

vi.mock('@/services/canvas/cardDocs', () => ({
  listCardDocs: async () => [],
  createCardDoc: async (input: { scope: CanvasScope; x: number; y: number; collapsed?: boolean }) => ({
    id: `card-${Date.now()}-${Math.random()}`,
    scope: input.scope,
    x: input.x,
    y: input.y,
    title: '',
    docJson: '',
    collapsed: input.collapsed ?? false,
    createdAt: 1000,
    updatedAt: 1000,
  }),
  updateCardDocContent: async () => {},
  updateCardDocPosition: async () => {},
  updateCardDocCollapsed: async (id: string, collapsed: boolean, pos?: { x: number; y: number }) => {
    collapsedCalls.push([id, collapsed, pos]);
  },
  deleteCardDoc: async () => {},
}));

import { useCanvasCardStore } from '../canvasCardStore';

const SCOPE: CanvasScope = { kind: 'book', id: 'bk-1' };
const card = (id: string, collapsed = false): CardDoc => ({
  id, scope: SCOPE, x: 0, y: 0, title: id, docJson: '', collapsed, createdAt: 1000, updatedAt: 1000,
});

const store = () => useCanvasCardStore.getState();
const open = (cardId: string, sourceCardId = 'src') =>
  store().openRefPopup({ cardId, sourceCardId, side: 'right' });

beforeEach(() => {
  collapsedCalls.length = 0;
  store().reset();
  useCanvasCardStore.setState({ cards: [card('src'), card('a', true), card('b', true), card('c', true)] });
});

describe('引用弹出态', () => {
  it('AC-toggle：同一张再点关闭，点另一张换链', () => {
    open('a');
    expect(store().refPopup).toEqual({ cardId: 'a', sourceCardId: 'src', side: 'right', stack: [] });

    open('a');
    expect(store().refPopup).toBeNull();

    open('a');
    store().replaceRefPopup('b');
    open('c', 'other');
    // 从别的卡点开是另一条链：返回栈不留
    expect(store().refPopup).toEqual({ cardId: 'c', sourceCardId: 'other', side: 'right', stack: [] });
  });

  it('AC-换卡 + 返回：压栈、逐级出栈、栈空再返回就关掉', () => {
    open('a');
    store().replaceRefPopup('b');
    expect(store().refPopup).toMatchObject({ cardId: 'b', sourceCardId: 'src', stack: ['a'] });

    store().replaceRefPopup('c');
    expect(store().refPopup).toMatchObject({ cardId: 'c', stack: ['a', 'b'] });

    store().popRefPopup();
    expect(store().refPopup).toMatchObject({ cardId: 'b', stack: ['a'] });
    store().popRefPopup();
    expect(store().refPopup).toMatchObject({ cardId: 'a', stack: [] });
    store().popRefPopup();
    expect(store().refPopup).toBeNull();
  });

  it('AC-关闭 / reset / loadCards 都清弹出', async () => {
    open('a');
    store().closeRefPopup();
    expect(store().refPopup).toBeNull();

    open('a');
    await store().loadCards(SCOPE);
    expect(store().refPopup).toBeNull();
  });
});

describe('删卡与弹出态', () => {
  it('AC-删卡清弹出：弹出卡 / 源卡 / 栈里的卡', async () => {
    open('a');
    await store().removeCard('a');
    expect(store().refPopup).toBeNull();

    useCanvasCardStore.setState({ cards: [card('src'), card('b', true), card('c', true)] });
    open('b');
    await store().removeCard('src');
    expect(store().refPopup).toBeNull();

    useCanvasCardStore.setState({ cards: [card('src'), card('b', true), card('c', true)] });
    open('b');
    store().replaceRefPopup('c');
    await store().removeCard('b');
    expect(store().refPopup).toBeNull();
  });

  it('AC-删别的卡：弹出态不动', async () => {
    open('b');
    await store().removeCard('c');
    expect(store().refPopup).toMatchObject({ cardId: 'b' });
    expect(store().cards.map(c => c.id)).toEqual(['src', 'a', 'b']);
  });
});

describe('收起卡片', () => {
  it('AC-收起：内存即时改并落库', async () => {
    await store().setCardCollapsed('src', true);

    expect(store().cards.find(c => c.id === 'src')?.collapsed).toBe(true);
    expect(collapsedCalls).toEqual([['src', true, undefined]]);
  });

  it('AC-钉回画布：带落点时坐标一起改', async () => {
    await store().setCardCollapsed('a', false, { x: 300, y: -20 });

    const pinned = store().cards.find(c => c.id === 'a');
    expect(pinned).toMatchObject({ collapsed: false, x: 300, y: -20 });
    expect(collapsedCalls).toEqual([['a', false, { x: 300, y: -20 }]]);
  });

  it('AC-新建收起卡：opts.collapsed 透传到库层', async () => {
    const created = await store().addCardAt(SCOPE, 10, 20, { collapsed: true });

    expect(created.collapsed).toBe(true);
    expect(store().cards.find(c => c.id === created.id)?.collapsed).toBe(true);
  });
});
