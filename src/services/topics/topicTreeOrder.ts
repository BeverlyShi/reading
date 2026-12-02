/**
 * topicTreeOrder — 主题左栏文件树的手排顺序：读、改、落盘（盘上格式见 core 的 topicTreeOrder）。
 *
 * 每个主题一份 `<主题>/.tree-order.json`，内存里按 wiki 根 + 主题缓存成 TreeOrder（键是文件夹的完整 rel）。
 *   · 改顺序先改内存（文件树同一帧就按新顺序排），再在后台排队写盘；同一个主题连着改几次只写最后那份。
 *   · 谁来改：文件树拖动 / 新建 / 导入 / 改名前把那一层整层记下（setTreeOrderLevel，记录就是当时看到的顺序，
 *     盘上已经没有的名字自然被清掉）；改名、移动由 relocate.rekeyRelState 收尾时换名字、换键（rekeyTreeOrder），
 *     删除由 deleteEntries / relocateRemoved 摘掉（forgetTreeOrder）。
 *   · 读失败（文件在、读不出）这个主题本次会话只读不写，免得拿空记录把用户排好的顺序盖掉；文件坏了当空记录。
 *   · 主题文件夹本身改名 / 删除：顺序文件跟着文件夹走，只丢掉缓存。
 */
import { useEffect } from 'react';
import { create } from 'zustand';
import { parseTreeOrderDoc, serializeTreeOrderDoc, treeOrderRel, type TreeOrderDoc } from '@reading/core/topicTreeOrder';
import { NO_TREE_ORDER, type TreeOrder } from '@/components/topics/topicTreeModel';
import { isTauri } from '@/services/env';
import { readFile, statPaths, writeFile } from '@/services/wiki/wikiService';

interface TreeOrderMove {
  from: string;
  to: string;
}

function parentOf(rel: string): string {
  const at = rel.lastIndexOf('/');
  return at === -1 ? '' : rel.slice(0, at);
}

function baseName(rel: string): string {
  return rel.slice(rel.lastIndexOf('/') + 1);
}

function topicOf(rel: string): string {
  return rel.split('/')[0];
}

const within = (rel: string, dir: string) => rel === dir || rel.startsWith(`${dir}/`);
const dedupe = (names: readonly string[]) => [...new Set(names.filter(Boolean))];

// ── 纯函数 ──────────────────────────────────────────────────────────────────

/** 盘上的文档（键相对主题）→ 内存里的 TreeOrder（键是完整 rel） */
export function docToTreeOrder(topic: string, doc: TreeOrderDoc): TreeOrder {
  return new Map(Object.entries(doc.folders).map(([dir, names]) => [dir ? `${topic}/${dir}` : topic, names]));
}

/** TreeOrder 里这个主题的部分 → 盘上的文档 */
export function treeOrderToDoc(topic: string, order: TreeOrder): TreeOrderDoc {
  const folders: Record<string, string[]> = {};
  for (const [dir, names] of order) {
    if (!within(dir, topic) || names.length === 0) continue;
    folders[dir === topic ? '' : dir.slice(topic.length + 1)] = [...names];
  }
  return { version: 1, folders };
}

/** 整层换成这份顺序 */
export function setOrderLevel(order: TreeOrder, dir: string, names: readonly string[]): TreeOrder {
  const next = dedupe(names);
  const current = order.get(dir);
  if (current && current.length === next.length && current.every((name, i) => name === next[i])) return order;
  const out = new Map(order);
  out.set(dir, next);
  return out;
}

/**
 * 挪动 / 改名之后：挪走的文件夹连同里面各层的记录换到新位置；同一层里改名原地换名字、位置不动；
 * 挪到别的文件夹的从旧那层摘掉（新那层的位置由拖放时先记好；没记的按名字排在记录后面）。没变化原样返回。
 */
export function rekeyOrder(order: TreeOrder, moves: readonly TreeOrderMove[]): TreeOrder {
  let out: Map<string, readonly string[]> | null = null;
  const edit = () => (out ??= new Map(order));
  for (const { from, to } of moves) {
    if (!from || !to || from === to) continue;
    const current = () => out ?? order;
    for (const [key, names] of [...current()]) {
      if (!within(key, from)) continue;
      edit().delete(key);
      edit().set(`${to}${key.slice(from.length)}`, names);
    }
    const fromDir = parentOf(from);
    const fromName = baseName(from);
    const level = current().get(fromDir);
    if (!level?.includes(fromName)) continue;
    if (fromDir === parentOf(to)) {
      const toName = baseName(to);
      edit().set(fromDir, dedupe(level.map(name => (name === fromName ? toName : name))));
    } else {
      edit().set(fromDir, level.filter(name => name !== fromName));
    }
  }
  return out ?? order;
}

/** 删掉之后：从所在那层摘掉名字，删掉的文件夹连同里面各层的记录一起丢 */
export function removeFromOrder(order: TreeOrder, rels: readonly string[]): TreeOrder {
  let out: Map<string, readonly string[]> | null = null;
  const edit = () => (out ??= new Map(order));
  for (const rel of rels) {
    if (!rel) continue;
    for (const key of [...(out ?? order).keys()]) if (within(key, rel)) edit().delete(key);
    const dir = parentOf(rel);
    const level = (out ?? order).get(dir);
    if (level?.includes(baseName(rel))) edit().set(dir, level.filter(name => name !== baseName(rel)));
  }
  return out ?? order;
}

// ── 缓存与落盘 ──────────────────────────────────────────────────────────────

interface TreeOrderState {
  /** 根 + 主题 → 顺序；没有这个键 = 还没读 */
  orders: Record<string, TreeOrder>;
}

const useTreeOrderStore = create<TreeOrderState>(() => ({ orders: {} }));

const keyOf = (root: string, topic: string) => `${root}\n${topic}`;
const loading = new Map<string, Promise<void>>();
/** 读失败的主题：本次会话只读不写 */
const unwritable = new Set<string>();
/** 已经排进写盘队列、还没写的主题 */
const dirty = new Set<string>();
let writes: Promise<void> = Promise.resolve();

/** 仅测试用 */
export function __resetTreeOrder(): void {
  useTreeOrderStore.setState({ orders: {} });
  loading.clear();
  unwritable.clear();
  dirty.clear();
  writes = Promise.resolve();
}

async function readDoc(root: string, topic: string): Promise<TreeOrderDoc> {
  const rel = treeOrderRel(topic);
  if (!rel || !isTauri()) return parseTreeOrderDoc(null);
  const [stat] = await statPaths(root, [rel]);
  if (!stat || stat.kind !== 'file') return parseTreeOrderDoc(null);
  return parseTreeOrderDoc(await readFile(root, rel));
}

/** 读进缓存（已经读过 / 正在读就等那一次） */
export function loadTreeOrder(root: string, topic: string): Promise<void> {
  const key = keyOf(root, topic);
  if (key in useTreeOrderStore.getState().orders) return Promise.resolve();
  const running = loading.get(key);
  if (running) return running;
  const job = readDoc(root, topic).catch(e => {
    console.warn('[topicTreeOrder] read failed, keeping it read-only:', topic, e);
    unwritable.add(key);
    return parseTreeOrderDoc(null);
  }).then(doc => {
    loading.delete(key);
    const { orders } = useTreeOrderStore.getState();
    if (!(key in orders)) useTreeOrderStore.setState({ orders: { ...orders, [key]: docToTreeOrder(topic, doc) } });
  });
  loading.set(key, job);
  return job;
}

function scheduleWrite(root: string, topic: string): void {
  const key = keyOf(root, topic);
  const rel = treeOrderRel(topic);
  if (!rel || !isTauri() || unwritable.has(key) || dirty.has(key)) return;
  dirty.add(key);
  writes = writes.then(async () => {
    dirty.delete(key);
    const order = useTreeOrderStore.getState().orders[key];
    if (!order) return;
    await writeFile(root, rel, serializeTreeOrderDoc(treeOrderToDoc(topic, order)));
  }).catch(e => console.warn('[topicTreeOrder] write failed:', topic, e));
}

/** 涉及的几个主题合起来改一次，改到的主题各自写盘。没读过的先读 */
function mutate(root: string, topics: readonly string[], fn: (order: TreeOrder) => TreeOrder): Promise<void> {
  const list = [...new Set(topics.filter(topic => !!treeOrderRel(topic)))];
  if (list.length === 0) return Promise.resolve();
  const run = () => {
    const { orders } = useTreeOrderStore.getState();
    const merged = new Map<string, readonly string[]>();
    for (const topic of list) for (const [dir, names] of orders[keyOf(root, topic)] ?? NO_TREE_ORDER) merged.set(dir, names);
    const next = fn(merged);
    if (next === merged) return;
    const patch: Record<string, TreeOrder> = {};
    for (const topic of list) {
      const key = keyOf(root, topic);
      const before = orders[key] ?? NO_TREE_ORDER;
      const after = new Map([...next].filter(([dir]) => within(dir, topic)));
      const same = before.size === after.size && [...after].every(([dir, names]) => before.get(dir) === names);
      if (same) continue;
      patch[key] = after;
    }
    if (Object.keys(patch).length === 0) return;
    useTreeOrderStore.setState({ orders: { ...useTreeOrderStore.getState().orders, ...patch } });
    for (const topic of list) if (keyOf(root, topic) in patch) scheduleWrite(root, topic);
  };
  const { orders } = useTreeOrderStore.getState();
  if (list.every(topic => keyOf(root, topic) in orders)) {
    run();
    return Promise.resolve();
  }
  return Promise.all(list.map(topic => loadTreeOrder(root, topic))).then(run);
}

/** 一层整层记下（文件树：拖动松手、新建、导入完、改名前） */
export function setTreeOrderLevel(root: string, dir: string, names: readonly string[]): Promise<void> {
  return mutate(root, [topicOf(dir)], order => setOrderLevel(order, dir, names));
}

/** 主题文件夹本身动了：顺序文件跟着文件夹走，只丢缓存 */
function forgetTopics(root: string, topics: readonly string[]): void {
  const { orders } = useTreeOrderStore.getState();
  const keys = topics.map(topic => keyOf(root, topic)).filter(key => key in orders);
  if (keys.length === 0) return;
  const next = { ...orders };
  for (const key of keys) delete next[key];
  useTreeOrderStore.setState({ orders: next });
}

/** 挪动 / 改名之后（relocate.rekeyRelState 收尾调） */
export function rekeyTreeOrder(root: string, moves: readonly TreeOrderMove[]): Promise<void> {
  const whole = moves.filter(move => !move.from.includes('/') || !move.to.includes('/'));
  forgetTopics(root, whole.flatMap(move => [topicOf(move.from), topicOf(move.to)]));
  const inner = moves.filter(move => !whole.includes(move) && move.from !== move.to);
  if (inner.length === 0) return Promise.resolve();
  return mutate(root, inner.flatMap(move => [topicOf(move.from), topicOf(move.to)]), order => rekeyOrder(order, inner));
}

/** 删掉之后（deleteEntries、relocate.relocateRemoved 收尾调） */
export function forgetTreeOrder(root: string, rels: readonly string[]): Promise<void> {
  forgetTopics(root, rels.filter(rel => rel && !rel.includes('/')));
  const inner = rels.filter(rel => rel.includes('/'));
  if (inner.length === 0) return Promise.resolve();
  return mutate(root, inner.map(topicOf), order => removeFromOrder(order, inner));
}

/** 一个主题的顺序（没读完时是空记录 = 全按名字排）；挂上就开始读 */
export function useTopicTreeOrder(root: string | null | undefined, topic: string): TreeOrder {
  const key = root && topic ? keyOf(root, topic) : '';
  const order = useTreeOrderStore(state => (key ? state.orders[key] : undefined));
  useEffect(() => {
    if (root && topic) void loadTreeOrder(root, topic);
  }, [root, topic]);
  return order ?? NO_TREE_ORDER;
}

/** 测试与非组件代码读当前缓存 */
export function getTopicTreeOrder(root: string, topic: string): TreeOrder | undefined {
  return useTreeOrderStore.getState().orders[keyOf(root, topic)];
}
