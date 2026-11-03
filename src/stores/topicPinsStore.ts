/**
 * topicPinsStore — 侧栏「工作台 › 主题」下用户手动固定的主题（按 wiki 根分开记）。
 *
 * 固定与状态无关：任何状态都能固定，改成阶段完成也不自动取消。顺序就是侧栏里的显示顺序。
 * 单机偏好，落 localStorage `wenji.topicPins` = `{ [wikiRoot]: rel[] }`（settings 表没有通用 kv，
 * 与侧栏开合同一口径，丢了只是回到空列表）。
 *
 * 种子：某个根第一次就绪时，没有记录就按最近编辑挑最多 3 个研究中主题先固定上；之后完全由用户管理——
 * 用户把它们全取消后留下的是空数组，key 还在，不会再种一遍。
 *
 * 存的 rel 可能因为主题被外部删掉 / 改名而失效，渲染时用 selectPinnedRels 过滤掉，但不回写：
 * 索引短暂不全（读失败、外部工具改到一半）时不至于把用户的固定丢掉。
 */
import { create } from 'zustand';
import { toast } from 'sonner';
import i18n from '@/i18n';
import type { WikiIndex, WikiPage } from '@/services/wiki/wikiIndex';

export const TOPIC_PINS_KEY = 'wenji.topicPins';

/** 侧栏「工作台」子列表收起/展开，同侧栏开合一样是单机偏好，丢了退回展开 */
export const TOPICS_OPEN_KEY = 'wenji.sidebar.topicsOpen';

/** 「工作台」下「主题」一节（已固定主题列表）收起/展开，口径同上 */
export const PINNED_OPEN_KEY = 'wenji.sidebar.pinnedOpen';

/** 首次种子最多固定几个 */
const SEED_LIMIT = 3;

export type TopicPins = Record<string, string[]>;

export function readTopicPins(): TopicPins {
  try {
    const raw = localStorage.getItem(TOPIC_PINS_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const result: TopicPins = {};
    for (const [root, rels] of Object.entries(parsed)) {
      if (Array.isArray(rels)) result[root] = rels.filter((rel): rel is string => typeof rel === 'string');
    }
    return result;
  } catch {
    return {};
  }
}

function readOpen(key: string): boolean {
  try {
    return localStorage.getItem(key) !== 'false';
  } catch {
    return true;
  }
}

function writeOpen(key: string, open: boolean) {
  try {
    localStorage.setItem(key, String(open));
  } catch {
    // 写不进去就只记这一程
  }
}

export function readTopicsOpen(): boolean {
  return readOpen(TOPICS_OPEN_KEY);
}

export function readPinnedOpen(): boolean {
  return readOpen(PINNED_OPEN_KEY);
}

function writeTopicPins(pins: TopicPins) {
  try {
    localStorage.setItem(TOPIC_PINS_KEY, JSON.stringify(pins));
  } catch {
    // 写不进去（隐私模式、配额满）就只记这一程，不影响这次固定
  }
}

interface TopicPinsStore {
  pins: TopicPins;
  /** 侧栏「工作台」子列表是否展开。放在这儿而不是侧栏组件里：从任何入口固定主题都要把它展开 */
  topicsOpen: boolean;
  setTopicsOpen: (open: boolean) => void;
  /** 「工作台」下「主题」一节是否展开，理由同上 */
  pinnedOpen: boolean;
  setPinnedOpen: (open: boolean) => void;
  /** 固定到末尾；已固定的原地不动 */
  pin: (root: string, rel: string) => void;
  unpin: (root: string, rel: string) => void;
  /** 挪到 toIndex（按「先把它拿出来之后」的列表算位置）；没固定的不动 */
  move: (root: string, rel: string, toIndex: number) => void;
  /** 主题改名：原位替换，顺序不变 */
  renameRel: (root: string, from: string, to: string) => void;
  /** 主题删除：从固定列表里摘掉 */
  removeRel: (root: string, rel: string) => void;
  /**
   * 按 rel 整体改写（relocate 用）：fn 返回新 rel 就换（顺序不变，换完重复的只留靠前那个），返回 null 就摘掉。
   * 这个根没有记录时不动（不落空列表，免得挡掉首次种子）
   */
  rewriteRels: (root: string, fn: (rel: string) => string | null) => void;
  /** 整列换掉：撤销用 */
  setRels: (root: string, rels: string[]) => void;
  /** 该根没有记录时才种：最近编辑的研究中主题，最多 3 个 */
  seedIfAbsent: (root: string, questionPages: WikiPage[]) => void;
}

export const useTopicPinsStore = create<TopicPinsStore>((set, get) => {
  const update = (root: string, next: (rels: string[]) => string[]) => {
    const pins = get().pins;
    const current = pins[root] ?? [];
    const rels = next(current);
    if (rels === current && root in pins) return;
    const merged = { ...pins, [root]: rels };
    writeTopicPins(merged);
    set({ pins: merged });
  };

  return {
    pins: readTopicPins(),

    topicsOpen: readTopicsOpen(),

    setTopicsOpen: open => {
      writeOpen(TOPICS_OPEN_KEY, open);
      set({ topicsOpen: open });
    },

    pinnedOpen: readPinnedOpen(),

    setPinnedOpen: open => {
      writeOpen(PINNED_OPEN_KEY, open);
      set({ pinnedOpen: open });
    },

    pin: (root, rel) => update(root, rels => (rels.includes(rel) ? rels : [...rels, rel])),

    unpin: (root, rel) => update(root, rels => (rels.includes(rel) ? rels.filter(r => r !== rel) : rels)),

    move: (root, rel, toIndex) => update(root, rels => {
      if (!rels.includes(rel)) return rels;
      const rest = rels.filter(r => r !== rel);
      const at = Math.max(0, Math.min(rest.length, toIndex));
      rest.splice(at, 0, rel);
      return rest.every((r, i) => r === rels[i]) ? rels : rest;
    }),

    renameRel: (root, from, to) => update(root, rels => {
      if (!rels.includes(from) || from === to) return rels;
      return rels.flatMap(r => (r === from ? (rels.includes(to) ? [] : [to]) : [r]));
    }),

    removeRel: (root, rel) => update(root, rels => (rels.includes(rel) ? rels.filter(r => r !== rel) : rels)),

    rewriteRels: (root, fn) => {
      if (!(root in get().pins)) return;
      update(root, rels => {
        const next: string[] = [];
        for (const rel of rels) {
          const to = fn(rel);
          if (to !== null && !next.includes(to)) next.push(to);
        }
        return next.length === rels.length && next.every((r, i) => r === rels[i]) ? rels : next;
      });
    },

    setRels: (root, rels) => update(root, () => [...rels]),

    seedIfAbsent: (root, questionPages) => {
      if (root in get().pins) return;
      const seeds = questionPages
        .filter(page => page.status === '部分回答') // i18n-exception: 页头 status 的落盘值
        .sort((a, b) => (b.mtimeMs ?? -Infinity) - (a.mtimeMs ?? -Infinity))
        .slice(0, SEED_LIMIT)
        .map(page => page.rel);
      update(root, () => seeds);
    },
  };
});

/** 有效的固定列表：只留索引里还在的主题页。纯函数，不回写存储 */
export function selectPinnedRels(pins: TopicPins, root: string | null, index: WikiIndex): string[] {
  if (!root) return [];
  return (pins[root] ?? []).filter(rel => index.byRel.get(rel)?.type === 'question');
}

/** toast 里的标题太长就截断（同 demo：14 字） */
function shortTitle(title: string): string {
  return title.length > 14 ? `${title.slice(0, 14)}…` : title;
}

/**
 * 固定（可指定落点），带「撤销」toast。已固定的只调整位置，不弹 toast。
 * 所有固定入口（主题卡菜单、主题页图钉、拖进侧栏）都走这里，顺带把「工作台」和其下「主题」一节都展开，让人看见它落在哪。
 */
export function pinTopic(root: string, rel: string, title: string, toIndex?: number) {
  const store = useTopicPinsStore.getState();
  if (!store.topicsOpen) store.setTopicsOpen(true);
  if (!store.pinnedOpen) store.setPinnedOpen(true);
  const before = store.pins[root] ?? [];
  const already = before.includes(rel);
  if (!already) store.pin(root, rel);
  if (toIndex !== undefined) store.move(root, rel, toIndex);
  if (already) return;
  toast(i18n.t('page:pins.pinned', { title: shortTitle(title) }), {
    action: { label: i18n.t('page:undo'), onClick: () => useTopicPinsStore.getState().setRels(root, before) },
  });
}

/** 取消固定，带「撤销」toast */
export function unpinTopic(root: string, rel: string) {
  const store = useTopicPinsStore.getState();
  const before = store.pins[root] ?? [];
  if (!before.includes(rel)) return;
  store.unpin(root, rel);
  toast(i18n.t('page:pins.unpinned'), {
    action: { label: i18n.t('page:undo'), onClick: () => useTopicPinsStore.getState().setRels(root, before) },
  });
}
