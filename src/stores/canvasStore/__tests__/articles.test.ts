/**
 * articles.test.ts — 产出物内存态的事件应用（生成文章 批次C）
 *
 * 覆盖 canvasStore/articles 切片：begin 是 upsert（同范围重写复用同一行，不能追加成两个节点）、
 * finish 更新终态与全文、delta 一概不进 store（每 token 换数组身份会把整块画布拖着重渲）。
 */
import { describe, it, expect, beforeEach } from 'vitest';

import { useCanvasStore } from '@/stores/canvasStore';
import type { CanvasArticle } from '@/services/canvas/types';

const art = (id: string, over: Partial<CanvasArticle> = {}): CanvasArticle => ({
  id, topicId: 'p1', islandId: '', title: '整份大纲', content: '', status: 'generating',
  instruction: '', createdAt: 100, updatedAt: 100, ...over,
});

beforeEach(() => {
  useCanvasStore.setState({ articles: [] });
});

describe('applyArticleEvent · begin', () => {
  it('新 id → 追加一行', () => {
    useCanvasStore.getState().applyArticleEvent({ type: 'begin', article: art('a1') });
    expect(useCanvasStore.getState().articles).toEqual([art('a1')]);
  });

  it('同 id → 整行替换，不追加（同范围重写复用同一行）', () => {
    useCanvasStore.setState({ articles: [art('a1', { content: '旧的半篇', status: 'aborted' })] });
    useCanvasStore.getState().applyArticleEvent({
      type: 'begin', article: art('a1', { title: '整份大纲', updatedAt: 200 }),
    });
    const { articles } = useCanvasStore.getState();
    expect(articles).toHaveLength(1);
    expect(articles[0]).toMatchObject({ id: 'a1', content: '', status: 'generating', updatedAt: 200 });
  });
});

describe('applyArticleEvent · finish', () => {
  it('更新那一行的状态与全文，别的行不动', () => {
    useCanvasStore.setState({ articles: [art('a1'), art('a2', { islandId: 'i2', title: '第二章' })] });
    useCanvasStore.getState().applyArticleEvent({
      type: 'finish', articleId: 'a2', topicId: 'p1', status: 'aborted', content: '写了一半',
    });
    const { articles } = useCanvasStore.getState();
    expect(articles[0]).toEqual(art('a1'));
    expect(articles[1]).toMatchObject({ id: 'a2', status: 'aborted', content: '写了一半' });
  });
});

describe('removeArticle', () => {
  it('只摘掉那一行，别的产出物不动（生成中的也能删）', async () => {
    useCanvasStore.setState({
      articles: [art('a1', { status: 'generating' }), art('a2', { islandId: 'i2', title: '第二章' })],
    });
    await useCanvasStore.getState().removeArticle('a1');
    expect(useCanvasStore.getState().articles).toEqual([art('a2', { islandId: 'i2', title: '第二章' })]);
  });
});

describe('applyArticleEvent · delta', () => {
  it('一概不进 store（数组身份都不换）', () => {
    const before = [art('a1')];
    useCanvasStore.setState({ articles: before });
    useCanvasStore.getState().applyArticleEvent({
      type: 'delta', articleId: 'a1', topicId: 'p1', content: '第一段…',
    });
    expect(useCanvasStore.getState().articles).toBe(before);
  });
});
