/**
 * topicData — 主题共享数据（学习路线 · 批 0）。
 *
 * 一个主题里的多个模块（可以跨页面）读写同一份 JSON：存在 `<主题>/.data/<名>.json`（隐藏目录，文件树与索引都不收）。
 *   · 写：按「根 + 主题 + 名字」排队一个个来；每次写前重读一遍盘，内容没变就不写（不多一次 git 提交）。
 *     走 wikiService.writeFile，与页面一样落盘即提交。要在盘上那份的基础上改一个键，用 updateTopicData（读改写都在队列里）。
 *   · 广播：写成功后通知同一主题下所有订阅者（打开着的模块 iframe）；外部改动（助手直接写这个文件）由
 *     useWikiWatcher 收到监听事件后调 reloadTopicDataFile 重读再广播。
 *   · 读失败 ≠ 不存在：先看盘上有没有，没有才返回 null；有但读不出或不是 JSON 对象就报错，绝不当空值。
 */
import i18n from '@/i18n';
import { isModuleJsonObject, parseTopicDataRel, TOPIC_DATA_DIR, TOPIC_DATA_LIMIT, topicDataRel } from '@reading/core/wikiModuleSpec';
import { ensureDir, readFile, statPaths, writeFile } from './wikiService';

export type TopicDataValue = Record<string, unknown>;
export type TopicDataListener = (name: string, value: TopicDataValue | null) => void;

/** 根 + 主题 → 订阅者 */
const listeners = new Map<string, Set<TopicDataListener>>();
/** 根 + 主题 + 名字 → 写盘队列的尾巴 */
const queues = new Map<string, Promise<unknown>>();

const topicKey = (root: string, topic: string) => `${root}\n${topic}`;

/** 仅测试用：模块级的订阅表与队列跨用例会残留 */
export function __resetTopicData(): void {
  listeners.clear();
  queues.clear();
}

/** 能存的共享数据：纯 JSON 对象，序列化后不超过上限 */
export function isTopicDataValue(value: unknown): value is TopicDataValue {
  return isModuleJsonObject(value, TOPIC_DATA_LIMIT);
}

function relOf(topic: string, name: string): string {
  const rel = topicDataRel(topic, name);
  if (!rel) throw new Error(i18n.t('editor:module.call.badName'));
  return rel;
}

function parseStored(text: string, name: string): TopicDataValue {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error(i18n.t('editor:module.call.badStored', { name }));
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(i18n.t('editor:module.call.badStored', { name }));
  return value as TopicDataValue;
}

/** 盘上的原文；文件不存在返回 null */
async function readText(root: string, rel: string): Promise<string | null> {
  const [stat] = await statPaths(root, [rel]);
  if (!stat || stat.kind !== 'file') return null;
  return await readFile(root, rel);
}

/** 读一份共享数据：不存在返回 null；存在但坏了抛错 */
export async function readTopicData(root: string, topic: string, name: string): Promise<TopicDataValue | null> {
  const text = await readText(root, relOf(topic, name));
  return text === null ? null : parseStored(text, name);
}

function broadcast(root: string, topic: string, name: string, value: TopicDataValue | null): void {
  for (const listener of [...(listeners.get(topicKey(root, topic)) ?? [])]) {
    try {
      listener(name, value);
    } catch (e) {
      console.warn('[topicData] listener failed:', e);
    }
  }
}

/** 按「根 + 主题 + 名字」排队：前一个写完（成败都算）才开始下一个 */
function enqueue(root: string, topic: string, name: string, job: () => Promise<void>): Promise<void> {
  const key = `${topicKey(root, topic)}\n${name}`;
  const run = (queues.get(key) ?? Promise.resolve()).then(job);
  const tail = run.catch(() => { /* 失败由调用方处理，队列照常往下走 */ });
  queues.set(key, tail);
  void tail.then(() => { if (queues.get(key) === tail) queues.delete(key); });
  return run;
}

/** 落盘（内容没变就不写）并广播；before 是盘上的原文，不存在为 null */
async function store(root: string, topic: string, name: string, rel: string, before: string | null, value: TopicDataValue): Promise<void> {
  const content = `${JSON.stringify(value, null, 2)}\n`;
  if (before !== content) {
    if (before === null) await ensureDir(root, `${topic}/${TOPIC_DATA_DIR}`);
    await writeFile(root, rel, content);
  }
  broadcast(root, topic, name, value);
}

/** 整体写入一份共享数据（排队、写前读盘），写成功后广播给同主题的订阅者 */
export function writeTopicData(root: string, topic: string, name: string, value: TopicDataValue): Promise<void> {
  const rel = relOf(topic, name);
  if (!isTopicDataValue(value)) return Promise.reject(new Error(i18n.t('editor:module.call.badValue')));
  return enqueue(root, topic, name, async () => store(root, topic, name, rel, await readText(root, rel), value));
}

/**
 * 读盘、改、写回，整个过程占着同一条队列（与 writeTopicData 串行）：update 拿到的是排到它时盘上的那份
 * （不存在为 null；坏了直接失败不写）。返回写进去的值。
 */
export function updateTopicData(
  root: string,
  topic: string,
  name: string,
  update: (current: TopicDataValue | null) => TopicDataValue,
): Promise<TopicDataValue> {
  let rel: string;
  try {
    rel = relOf(topic, name);
  } catch (e) {
    return Promise.reject(e);
  }
  let written: TopicDataValue = {};
  return enqueue(root, topic, name, async () => {
    const before = await readText(root, rel);
    const next = update(before === null ? null : parseStored(before, name));
    if (!isTopicDataValue(next)) throw new Error(i18n.t('editor:module.call.badValue'));
    await store(root, topic, name, rel, before, next);
    written = next;
  }).then(() => written);
}

/** 订阅一个主题的共享数据变化；返回退订函数 */
export function subscribeTopicData(root: string, topic: string, listener: TopicDataListener): () => void {
  const key = topicKey(root, topic);
  let set = listeners.get(key);
  if (!set) listeners.set(key, set = new Set());
  set.add(listener);
  return () => {
    set.delete(listener);
    if (set.size === 0 && listeners.get(key) === set) listeners.delete(key);
  };
}

/**
 * 外部改了某份共享数据（文件监听报上来的 rel）：重读并广播。文件没了广播 null；内容坏了不广播（模块手里那份照旧）。
 * 不是共享数据的 rel 什么都不做。
 */
export async function reloadTopicDataFile(root: string, rel: string): Promise<void> {
  const parsed = parseTopicDataRel(rel);
  if (!parsed) return;
  let value: TopicDataValue | null;
  try {
    value = await readTopicData(root, parsed.topic, parsed.name);
  } catch (e) {
    console.warn('[topicData] reload failed:', rel, e);
    return;
  }
  broadcast(root, parsed.topic, parsed.name, value);
}
