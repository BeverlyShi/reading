import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { WikiIndex, WikiPage } from '@/services/wiki/wikiIndex';
import type { QuestionStatus } from '@/services/wiki/frontmatter';

const toast = vi.hoisted(() => vi.fn());
vi.mock('sonner', () => ({ toast }));

import {
  TOPIC_PINS_KEY, pinTopic, readTopicPins, selectPinnedRels, unpinTopic, useTopicPinsStore,
} from '../topicPinsStore';

function topic(rel: string, status: QuestionStatus, mtimeMs: number | null): WikiPage {
  return { rel, type: 'question', title: rel, status, mtimeMs } as unknown as WikiPage;
}

function indexOf(pages: WikiPage[]): WikiIndex {
  return { byRel: new Map(pages.map(page => [page.rel, page])) } as unknown as WikiIndex;
}

const store = () => useTopicPinsStore.getState();
const stored = () => JSON.parse(localStorage.getItem(TOPIC_PINS_KEY) ?? '{}');

beforeEach(() => {
  localStorage.clear();
  useTopicPinsStore.setState({ pins: {} });
  toast.mockClear();
});

describe('种子', () => {
  const pages = [
    topic('q/a.md', '部分回答', 100),
    topic('q/b.md', '部分回答', null),
    topic('q/c.md', '未解答', 900),
    topic('q/d.md', '部分回答', 300),
    topic('q/e.md', '已回答', 800),
    topic('q/f.md', '部分回答', 200),
  ];

  it('没有记录才种：只取研究中，按编辑时间倒序，null 排最后，最多 3 个', () => {
    store().seedIfAbsent('/wiki', pages);
    expect(store().pins['/wiki']).toEqual(['q/d.md', 'q/f.md', 'q/a.md']);
    expect(stored()).toEqual({ '/wiki': ['q/d.md', 'q/f.md', 'q/a.md'] });
  });

  it('null 的编辑时间排在有时间的后面', () => {
    store().seedIfAbsent('/wiki', [topic('q/b.md', '部分回答', null), topic('q/a.md', '部分回答', 1)]);
    expect(store().pins['/wiki']).toEqual(['q/a.md', 'q/b.md']);
  });

  it('已有记录不种', () => {
    store().setRels('/wiki', ['q/c.md']);
    store().seedIfAbsent('/wiki', pages);
    expect(store().pins['/wiki']).toEqual(['q/c.md']);
  });

  it('全部取消后留下空数组，不再重种', () => {
    store().seedIfAbsent('/wiki', pages);
    for (const rel of [...store().pins['/wiki']]) store().unpin('/wiki', rel);
    expect(stored()).toEqual({ '/wiki': [] });
    store().seedIfAbsent('/wiki', pages);
    expect(store().pins['/wiki']).toEqual([]);
  });

  it('没有研究中主题也写下空记录，之后不再种', () => {
    store().seedIfAbsent('/wiki', [topic('q/c.md', '未解答', 1)]);
    expect(stored()).toEqual({ '/wiki': [] });
    store().seedIfAbsent('/wiki', pages);
    expect(store().pins['/wiki']).toEqual([]);
  });

  it('从 localStorage 读回；坏数据当没有', () => {
    localStorage.setItem(TOPIC_PINS_KEY, JSON.stringify({ '/wiki': ['q/a.md', 3] }));
    expect(readTopicPins()).toEqual({ '/wiki': ['q/a.md'] });
    localStorage.setItem(TOPIC_PINS_KEY, '{oops');
    expect(readTopicPins()).toEqual({});
  });
});

describe('固定操作', () => {
  it('pin 追加到末尾且不重复，unpin 摘掉', () => {
    store().pin('/wiki', 'q/a.md');
    store().pin('/wiki', 'q/b.md');
    store().pin('/wiki', 'q/a.md');
    expect(store().pins['/wiki']).toEqual(['q/a.md', 'q/b.md']);
    store().unpin('/wiki', 'q/a.md');
    expect(stored()).toEqual({ '/wiki': ['q/b.md'] });
  });

  it('move 按拿出来之后的位置插入，越界夹到两端，没固定的不动', () => {
    store().setRels('/wiki', ['a', 'b', 'c', 'd']);
    store().move('/wiki', 'd', 0);
    expect(store().pins['/wiki']).toEqual(['d', 'a', 'b', 'c']);
    store().move('/wiki', 'd', 2);
    expect(store().pins['/wiki']).toEqual(['a', 'b', 'd', 'c']);
    store().move('/wiki', 'a', 99);
    expect(store().pins['/wiki']).toEqual(['b', 'd', 'c', 'a']);
    store().move('/wiki', 'x', 0);
    expect(store().pins['/wiki']).toEqual(['b', 'd', 'c', 'a']);
  });

  it('renameRel 原位替换，removeRel 摘掉', () => {
    store().setRels('/wiki', ['a', 'b', 'c']);
    store().renameRel('/wiki', 'b', 'b2');
    expect(store().pins['/wiki']).toEqual(['a', 'b2', 'c']);
    store().removeRel('/wiki', 'a');
    expect(stored()).toEqual({ '/wiki': ['b2', 'c'] });
  });

  it('按根隔离', () => {
    store().pin('/wiki', 'q/a.md');
    store().pin('/other', 'q/b.md');
    store().seedIfAbsent('/third', [topic('q/c.md', '部分回答', 1)]);
    store().removeRel('/other', 'q/a.md');
    expect(stored()).toEqual({ '/wiki': ['q/a.md'], '/other': ['q/b.md'], '/third': ['q/c.md'] });
  });

  it('选择器过滤掉索引里已不存在的 rel，不回写存储', () => {
    store().setRels('/wiki', ['q/a.md', 'q/gone.md', 'sources/s.md', 'q/b.md']);
    const index = indexOf([
      topic('q/a.md', '未解答', 1),
      topic('q/b.md', '已回答', 1),
      { rel: 'sources/s.md', type: 'source' } as unknown as WikiPage,
    ]);
    expect(selectPinnedRels(store().pins, '/wiki', index)).toEqual(['q/a.md', 'q/b.md']);
    expect(selectPinnedRels(store().pins, '/other', index)).toEqual([]);
    expect(selectPinnedRels(store().pins, null, index)).toEqual([]);
    expect(stored()['/wiki']).toHaveLength(4);
  });
});

describe('toast 与撤销', () => {
  type ToastOptions = { action: { label: string; onClick: () => void } };
  const lastAction = () => (toast.mock.calls[toast.mock.calls.length - 1][1] as ToastOptions).action;

  it('固定弹 toast，撤销回到固定前', () => {
    store().setRels('/wiki', ['q/a.md']);
    pinTopic('/wiki', 'q/b.md', '一个非常非常非常非常长的主题标题啊', 0);
    expect(store().pins['/wiki']).toEqual(['q/b.md', 'q/a.md']);
    expect(toast).toHaveBeenCalledWith('已把「一个非常非常非常非常长的主题…」固定到侧栏', expect.anything());
    expect(lastAction().label).toBe('撤销');
    lastAction().onClick();
    expect(store().pins['/wiki']).toEqual(['q/a.md']);
  });

  it('已固定的再固定只调整位置，不弹 toast', () => {
    store().setRels('/wiki', ['q/a.md', 'q/b.md']);
    pinTopic('/wiki', 'q/b.md', 'b', 0);
    expect(store().pins['/wiki']).toEqual(['q/b.md', 'q/a.md']);
    expect(toast).not.toHaveBeenCalled();
  });

  it('取消固定弹 toast，撤销恢复原位置', () => {
    store().setRels('/wiki', ['q/a.md', 'q/b.md', 'q/c.md']);
    unpinTopic('/wiki', 'q/b.md');
    expect(store().pins['/wiki']).toEqual(['q/a.md', 'q/c.md']);
    expect(toast).toHaveBeenCalledWith('已从侧栏取消固定，主题本身不受影响', expect.anything());
    lastAction().onClick();
    expect(store().pins['/wiki']).toEqual(['q/a.md', 'q/b.md', 'q/c.md']);
  });
});
