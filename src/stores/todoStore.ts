/**
 * todoStore — 工作台首页待办的内存态（工作台首页 · 批 2）。
 *
 * 数据真源是 wiki 根的 `待办.md`（格式见 services/todos/todoFile），这里只做「按根加载 + 串行写盘」。
 * 根由 App 级的 useTodoAutoComplete 跟着 wikiStore 设进来；没设根是不可用态，不能添加。
 *
 * 三条口径：
 *   · 读失败 ≠ 文件不存在。读失败时用列树核一下文件在不在：在 = 读失败（报错态，绝不当空列表写回去盖掉用户文件），
 *     不在 = 空列表，第一次添加时 createFile 新建。
 *   · 所有写操作排进同一条队列一个个来，连点不会乱序，也不会两次读改写互相覆盖。
 *   · 文件随时可能被外部编辑器改过，所以每次写之前都重读一遍盘、在最新全文上做改动（不是拿内存里那份
 *     盖回去）。认不出的行原样保留，外部改的别的行因此不丢；条目 id 按「内容 + 顺序」接回上一版的
 *     （rebaseTodoIds），外部改动不碰的那几条，界面手里的 id 仍然有效；被外部改掉的那条找不到就什么都不做。
 *
 * 每个写操作返回撤销用的快照（前后全文）。撤销 = 盘上还是「之后」那份才写回「之前」，否则说明之后又有改动，
 * 不盖、返回 false——依次撤销最近的几步仍然成立（撤掉后一步，盘面正好回到前一步的「之后」）。
 */
import { create } from 'zustand';
import {
  insertTodo, normalizeTodoText, parseTodos, rebaseTodoIds, removeTodo, resolveTodoTopic, serializeTodos,
  TODO_FILE_REL, todayString, todoLinkFor, todosOf, updateTodo, type TodoDoc, type TodoItem,
} from '@/services/todos/todoFile';
import { buildNameIndex } from '@/services/wiki/pageView';
import { createFile, deleteFile, listTree, readFile, writeFile } from '@/services/wiki/wikiService';
import i18n from '@/i18n';

export type TodoStatus = 'unavailable' | 'loading' | 'ready' | 'error';

export interface TodoSnapshot {
  root: string;
  /** 操作前的全文；null = 那时文件还不存在 */
  before: string | null;
  /** 操作后的全文 */
  after: string;
}

interface TodoStore {
  root: string | null;
  status: TodoStatus;
  /** 文件顺序 = 显示顺序 */
  items: TodoItem[];
  error: string | null;
  /** 根变化时调（同一个根重复调不重载）；null = 不可用态 */
  setRoot: (root: string | null) => void;
  /** 重读一次盘（窗口聚焦时）；读失败进报错态，不清空 */
  reload: () => Promise<void>;
  /** 加在第一条待办之前；文字空的不加（返回 null） */
  add: (text: string) => Promise<TodoSnapshot | null>;
  /** 勾上记今天（手动完成，不带 #随主题）；取消勾选清掉日期与标记 */
  toggle: (id: string) => Promise<TodoSnapshot | null>;
  remove: (id: string) => Promise<TodoSnapshot | null>;
  linkTopic: (id: string, topicRel: string) => Promise<TodoSnapshot | null>;
  unlink: (id: string) => Promise<TodoSnapshot | null>;
  /** 关联到这个主题的未完成待办全部勾上、记 #随主题；一条都没有返回 null */
  completeByTopic: (topicRel: string) => Promise<TodoSnapshot | null>;
  /** 撤销：盘上还是快照的「之后」才恢复；已有新改动返回 false */
  restore: (snapshot: TodoSnapshot) => Promise<boolean>;
  /** 整文件文本改写（主题改名改链接用），同样排队；文件不存在什么都不做 */
  rewriteText: (root: string, rewrite: (text: string) => string) => Promise<void>;
}

/** 上一次见到的盘面：全文没变就沿用这份解析结果，条目 id 不变 */
let current: { root: string; text: string | null; doc: TodoDoc } | null = null;
/** 写盘队列：后一个等前一个落定（成败都等） */
let tail: Promise<unknown> = Promise.resolve();
let idSeq = 0;
const makeId = () => `todo-${++idSeq}`;

/** 仅测试用：模块级的盘面缓存与队列跨用例会残留 */
export function __resetTodoStore() {
  current = null;
  tail = Promise.resolve();
  useTodoStore.setState({ root: null, status: 'unavailable', items: [], error: null });
}

function enqueue<T>(job: () => Promise<T>): Promise<T> {
  const run = tail.then(job);
  tail = run.catch(() => { /* 失败由调用方处理，队列照常往下走 */ });
  return run;
}

/** 读盘：文件不存在返回 null；读失败（文件在但读不出）抛错 */
async function readDisk(root: string): Promise<string | null> {
  try {
    return await readFile(root, TODO_FILE_REL);
  } catch (e) {
    const tree = await listTree(root).catch(() => null);
    if (!tree || tree.some(entry => entry.relPath === TODO_FILE_REL)) throw e;
    return null;
  }
}

/**
 * 记下这份盘面并上屏（内容没变且已是就绪态就不惊动订阅者）。
 * 只认当前根：排队期间换了根，旧根上那一单照样落盘，但不碰新根的缓存与界面。
 */
function adopt(root: string, text: string | null, doc: TodoDoc) {
  const state = useTodoStore.getState();
  if (state.root !== root) return;
  const same = current?.root === root && current.doc === doc;
  current = { root, text, doc };
  if (same && state.status === 'ready') return;
  useTodoStore.setState({ items: todosOf(doc), status: 'ready', error: null });
}

/** 盘面 → 解析结果；全文没变沿用上一份，变了重新解析并接回 id */
function sync(root: string, text: string | null): TodoDoc {
  const doc = current?.root === root && current.text === text
    ? current.doc
    : rebaseTodoIds(current?.root === root ? current.doc : null, parseTodos(text ?? ''), makeId);
  adopt(root, text, doc);
  return doc;
}

function messageOf(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** 当前根下的一次读改写：重读 → 在最新盘面上改 → 有变化才写。没变化（含 id 找不到）返回 null */
function mutate(apply: (doc: TodoDoc) => TodoDoc | null | Promise<TodoDoc | null>): Promise<TodoSnapshot | null> {
  const root = useTodoStore.getState().root;
  if (!root) return Promise.reject(new Error(i18n.t('workbench:todo.noWikiRoot')));
  return enqueue(async () => {
    const before = await readDisk(root);
    const doc = sync(root, before);
    const next = await apply(doc);
    if (!next || next === doc) return null;
    const after = serializeTodos(next);
    if (before === null) await createFile(root, TODO_FILE_REL, after);
    else await writeFile(root, TODO_FILE_REL, after);
    adopt(root, after, next);
    return { root, before, after };
  });
}

/**
 * 当下索引的名字表：主题链接按它解析。索引 store 按需取——主题改名（renameTopic）要用这个 store，
 * 静态引会把索引 store 那一串（审查、归属落库）拖进所有引改名工具的地方。
 */
async function namesNow() {
  const { useWikiIndexStore } = await import('./wikiIndexStore');
  return buildNameIndex(useWikiIndexStore.getState().index);
}

function findItem(doc: TodoDoc, id: string): TodoItem | undefined {
  return todosOf(doc).find(item => item.id === id);
}

export const useTodoStore = create<TodoStore>((set, get) => ({
  root: null,
  status: 'unavailable',
  items: [],
  error: null,

  setRoot: root => {
    if (root === get().root) return;
    set({ root, status: root ? 'loading' : 'unavailable', items: [], error: null });
    if (root) void get().reload();
  },

  reload: () => enqueue(async () => {
    const root = get().root;
    if (!root) return;
    try {
      sync(root, await readDisk(root));
    } catch (e) {
      if (get().root === root) set({ status: 'error', error: i18n.t('workbench:todo.loadFailed', { message: messageOf(e) }) });
    }
  }),

  add: text => {
    const clean = normalizeTodoText(text);
    if (!clean) return Promise.resolve(null);
    return mutate(doc => insertTodo(doc, makeId(), { text: clean, done: false, link: null, doneDate: null, viaTopic: false }));
  },

  toggle: id => mutate(doc => {
    const item = findItem(doc, id);
    if (!item) return null;
    return item.done
      ? updateTodo(doc, id, { done: false, doneDate: null, viaTopic: false })
      : updateTodo(doc, id, { done: true, doneDate: todayString(), viaTopic: false });
  }),

  remove: id => mutate(doc => removeTodo(doc, id)),

  linkTopic: (id, topicRel) => mutate(async doc => updateTodo(doc, id, { link: todoLinkFor(topicRel, await namesNow()) })),

  unlink: id => mutate(doc => updateTodo(doc, id, { link: null })),

  completeByTopic: topicRel => mutate(async doc => {
    const names = await namesNow();
    const today = todayString();
    let next = doc;
    for (const item of todosOf(doc)) {
      if (item.done || resolveTodoTopic(item.link, names)?.rel !== topicRel) continue;
      next = updateTodo(next, item.id, { done: true, doneDate: today, viaTopic: true }) ?? next;
    }
    return next;
  }),

  restore: snapshot => enqueue(async () => {
    const { root } = snapshot;
    const disk = await readDisk(root);
    if (disk !== snapshot.after) {
      sync(root, disk);
      return false;
    }
    if (snapshot.before === null) await deleteFile(root, TODO_FILE_REL);
    else await writeFile(root, TODO_FILE_REL, snapshot.before);
    sync(root, snapshot.before);
    return true;
  }),

  rewriteText: (root, rewrite) => enqueue(async () => {
    const text = await readDisk(root);
    if (text === null) return;
    const next = rewrite(text);
    if (next === text) return;
    await writeFile(root, TODO_FILE_REL, next);
    sync(root, next);
  }),
}));
