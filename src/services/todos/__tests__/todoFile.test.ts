// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { buildWikiIndex } from '@/services/wiki/wikiIndex';
import { buildNameIndex } from '@/services/wiki/pageView';
import {
  formatTodoLine, insertTodo, normalizeTodoText, parseTodos, rebaseTodoIds, removeTodo, resolveTodoTopic,
  serializeTodos, todoLinkFor, todosOf, updateTodo,
} from '../todoFile';

const fields = (text: string, extra: Partial<Parameters<typeof formatTodoLine>[0]> = {}) => ({
  text, done: false, link: null, doneDate: null, viaTopic: false, ...extra,
});

async function namesOf(rels: string[]) {
  const index = await buildWikiIndex({
    listTree: async () => rels.map(relPath => ({ relPath, name: relPath.split('/').pop()!, isDir: false, mtimeMs: 1 })),
    readFile: async () => '---\nstatus: 未解答\n---\n\n',
  });
  return buildNameIndex(index);
}

describe('parseTodos / serializeTodos', () => {
  it.each([
    ['空文件', ''],
    ['只有换行', '\n\n'],
    ['典型文件', '# 待办\n\n- [ ] 研究 AI 生物医药\n- [x] 对比 [[主题甲]] ✅ 2026-10-02 #随主题\n- [x] 导出文档 ✅ 2026-09-30\n'],
    ['不以换行结尾', '- [ ] 甲\n- [ ] 乙'],
    ['CRLF', '- [ ] 甲\r\n- [x] 乙 ✅ 2026-01-01\r\n随手写的一段\r\n'],
    ['多空格与 X、* 号', '*   [X]   多空格  [[主题]]   ✅  2026-01-01   \n+ [ ] 加号'],
    ['BOM', '\uFEFF- [ ] 甲\n'],
    ['围栏与别家状态', '```\n- [ ] 代码里的\n```\n- [-] 取消的\n  - [ ] 缩进子项\n- [ ]\n- [ ]   \n'],
  ])('%s：往返逐字不变', (_name, md) => {
    expect(serializeTodos(parseTodos(md))).toBe(md);
  });

  it('从行尾往前剥链接 / 日期 / 标记，顺序不限；文字里的 [ # emoji 原样', () => {
    const md = [
      '- [ ] 搞清楚 KV cache [为什么] #省算力 🚀 [[questions/甲|别名]]',
      '- [x] 对比 minimax 和 h3 [[乙]] ✅ 2026-10-02 #随主题',
      '- [x] 先打标记 #随主题 ✅ 2026-10-03',
      '- [x] 日期在链接前 ✅ 2026-10-04 [[丙]]',
      '- [x] 把文档导出给同事 ✅ 2026-09-30',
      '- [ ] 中间的 [[链接]] 不剥 末尾文字',
      '- [ ] 贴着的#随主题',
      '- [ ] [[只有链接]]',
    ].join('\n');
    const items = todosOf(parseTodos(md)).map(({ id: _id, ...rest }) => rest);
    expect(items).toEqual([
      { text: '搞清楚 KV cache [为什么] #省算力 🚀', done: false, link: 'questions/甲|别名', doneDate: null, viaTopic: false, line: 0 },
      { text: '对比 minimax 和 h3', done: true, link: '乙', doneDate: '2026-10-02', viaTopic: true, line: 1 },
      { text: '先打标记', done: true, link: null, doneDate: '2026-10-03', viaTopic: true, line: 2 },
      { text: '日期在链接前', done: true, link: '丙', doneDate: '2026-10-04', viaTopic: false, line: 3 },
      { text: '把文档导出给同事', done: true, link: null, doneDate: '2026-09-30', viaTopic: false, line: 4 },
      { text: '中间的 [[链接]] 不剥 末尾文字', done: false, link: null, doneDate: null, viaTopic: false, line: 5 },
      { text: '贴着的#随主题', done: false, link: null, doneDate: null, viaTopic: false, line: 6 },
      { text: '', done: false, link: '只有链接', doneDate: null, viaTopic: false, line: 7 },
    ]);
  });

  it('行尾链接的名字里带方括号也整段剥成链接', () => {
    const items = todosOf(parseTodos('- [ ] 读完它 [[sources/[AINews] 日报.md|[AINews] 日报]]'));
    expect(items[0]).toMatchObject({ text: '读完它', link: 'sources/[AINews] 日报.md|[AINews] 日报' });
  });

  it('认不出的行不算待办：标题、段落、围栏里的、别家状态、缩进子项、空任务', () => {
    const doc = parseTodos('# 标题\n段落\n```\n- [ ] 代码\n```\n- [-] 取消\n  - [ ] 子项\n- [ ]\n-[ ] 没空格\n- [ ] 真的\n');
    expect(todosOf(doc).map(item => item.text)).toEqual(['真的']);
  });

  it('中文与多空格：文字两头的空白去掉，中间的保留', () => {
    const [item] = todosOf(parseTodos('-    [ ]    读完  《思考，快与慢》   [[认知 偏差]]  '));
    expect(item.text).toBe('读完  《思考，快与慢》');
    expect(item.link).toBe('认知 偏差');
  });
});

describe('改动后写回', () => {
  const md = '# 我的待办\r\n\r\n手写的说明\r\n* [X] 旧的 ✅ 2026-01-01\r\n- [ ] 甲\r\n\r\n## 尾巴\r\n';

  it('插入在第一条待办之前，沿用文件的换行符，其余行原样', () => {
    const next = insertTodo(parseTodos(md), 'n1', fields('新的'));
    expect(serializeTodos(next)).toBe('# 我的待办\r\n\r\n手写的说明\r\n- [ ] 新的\r\n* [X] 旧的 ✅ 2026-01-01\r\n- [ ] 甲\r\n\r\n## 尾巴\r\n');
    expect(todosOf(next)[0]).toMatchObject({ id: 'n1', text: '新的', line: 3 });
  });

  it('没有待办时接在文末：空文件、有换行结尾、没换行结尾', () => {
    expect(serializeTodos(insertTodo(parseTodos(''), 'n', fields('甲')))).toBe('- [ ] 甲\n');
    expect(serializeTodos(insertTodo(parseTodos('# 待办\n'), 'n', fields('甲')))).toBe('# 待办\n- [ ] 甲\n');
    expect(serializeTodos(insertTodo(parseTodos('# 待办'), 'n', fields('甲')))).toBe('# 待办\n- [ ] 甲');
  });

  it('改一条只重排那一行（保留项目符号），手改的行不动', () => {
    const doc = parseTodos(md);
    const old = todosOf(doc)[0];
    const next = updateTodo(doc, old.id, { done: false, doneDate: null, viaTopic: false })!;
    expect(serializeTodos(next)).toBe('# 我的待办\r\n\r\n手写的说明\r\n* [ ] 旧的\r\n- [ ] 甲\r\n\r\n## 尾巴\r\n');
    const linked = updateTodo(next, todosOf(next)[1].id, { link: '主题', done: true, doneDate: '2026-10-06', viaTopic: true })!;
    expect(serializeTodos(linked)).toContain('- [x] 甲 [[主题]] ✅ 2026-10-06 #随主题\r\n');
    expect(updateTodo(doc, 'missing', { done: true })).toBeNull();
  });

  it('删除连同换行一起去掉；删最后一行（没换行结尾）时文件仍不以换行结尾', () => {
    const doc = parseTodos(md);
    const next = removeTodo(doc, todosOf(doc)[1].id)!;
    expect(serializeTodos(next)).toBe('# 我的待办\r\n\r\n手写的说明\r\n* [X] 旧的 ✅ 2026-01-01\r\n\r\n## 尾巴\r\n');
    const tail = parseTodos('- [ ] 甲\n- [ ] 乙');
    expect(serializeTodos(removeTodo(tail, todosOf(tail)[1].id)!)).toBe('- [ ] 甲');
    expect(removeTodo(doc, 'missing')).toBeNull();
  });

  it('规范格式：文字 链接 日期 标记', () => {
    expect(formatTodoLine(fields('甲', { done: true, link: 'X', doneDate: '2026-10-06', viaTopic: true })))
      .toBe('- [x] 甲 [[X]] ✅ 2026-10-06 #随主题');
    expect(formatTodoLine(fields('乙'), '*')).toBe('* [ ] 乙');
  });

  it('文字收成单行', () => {
    expect(normalizeTodoText('  第一行\n  第二行\r\n第三行 ')).toBe('第一行 第二行 第三行');
  });
});

describe('rebaseTodoIds', () => {
  it('内容相同的行按顺序接上旧 id，新行给新 id', () => {
    let n = 0;
    const makeId = () => `new${++n}`;
    const prev = rebaseTodoIds(null, parseTodos('- [ ] 甲\n- [ ] 甲\n- [ ] 乙\n'), makeId);
    expect(todosOf(prev).map(item => item.id)).toEqual(['new1', 'new2', 'new3']);
    const next = rebaseTodoIds(prev, parseTodos('- [ ] 外部加的\n- [ ] 甲\n- [ ] 乙\n- [ ] 甲\n'), makeId);
    expect(todosOf(next).map(item => item.id)).toEqual(['new4', 'new1', 'new3', 'new2']);
  });
});

describe('主题链接', () => {
  it('按索引解析到主题；解析到的不是主题（主题已删、只剩同名概念）也算找不到', async () => {
    const names = await namesOf(['questions/甲.md', 'questions/子/乙.md', 'concepts/丙.md', 'concepts/甲.md']);
    expect(resolveTodoTopic('甲', names)?.rel).toBe('questions/甲.md');
    expect(resolveTodoTopic('questions/子/乙', names)?.rel).toBe('questions/子/乙.md');
    expect(resolveTodoTopic('乙|别名', names)?.rel).toBe('questions/子/乙.md');
    expect(resolveTodoTopic('丙', names)).toBeNull();
    expect(resolveTodoTopic('不存在', names)).toBeNull();
    expect(resolveTodoTopic(null, names)).toBeNull();
  });

  it('关联时写标题；标题解析不回它（同名）才写带目录的', async () => {
    const names = await namesOf(['questions/甲.md', 'questions/子/甲.md', 'questions/乙.md']);
    expect(todoLinkFor('questions/乙.md', names)).toBe('乙');
    expect(todoLinkFor('questions/刚建的.md', names)).toBe('刚建的');
    // 同名的两个只有一个能按标题解析回自己，另一个写带目录的；两者都能解析回原主题
    const links = ['questions/甲.md', 'questions/子/甲.md'].map(rel => todoLinkFor(rel, names));
    expect(links.filter(link => link === '甲')).toHaveLength(1);
    expect(links.map(link => resolveTodoTopic(link, names)?.rel)).toEqual(['questions/甲.md', 'questions/子/甲.md']);
  });
});
