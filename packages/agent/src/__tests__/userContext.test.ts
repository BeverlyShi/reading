import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { formatUserContext, selectionSaver } from '../extensions/userContext.js';

const HEAD = '[用户此刻在 app 里的位置，仅供参考，用户问的不一定和它有关] ';
const tmp = mkdtempSync(join(tmpdir(), 'wenji-ctx-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe('formatUserContext：每轮附的一行「用户在哪」', () => {
  it('app 没开、没有现场时不附', () => {
    expect(formatUserContext(null, 'zh')).toBeNull();
    expect(formatUserContext({ app_running: false }, 'zh')).toBeNull();
    expect(formatUserContext({ app_running: true }, 'zh')).toBeNull();
  });

  it('写明仅供参考：屏、主题（文件夹、简介）、页面路径、2000 字以内的选中文字原样放', () => {
    const selection = '第一行\n甲'.repeat(400);
    const line = formatUserContext({
      app_running: true,
      view: 'topic',
      topic: 'AI 生物医药',
      topic_folder: 'AI 生物医药',
      topic_intro: '研究 AI 怎么改变新药研发。',
      page: { title: '研究笔记', kind: '文档', path: 'AI 生物医药/研究笔记.md' },
      selection,
    }, 'zh')!;
    expect(line).toBe(`${HEAD}主题页；主题「AI 生物医药」（文件夹 AI 生物医药/；简介：研究 AI 怎么改变新药研发。）；`
      + `页面「研究笔记」（文档，AI 生物医药/研究笔记.md）；选中了：「${selection}」`);
  });

  it('选中超过 2000 字：全文写进临时文件，这行只给路径；没有存放处时截断', () => {
    const long = '乙'.repeat(2001);
    const line = formatUserContext({ app_running: true, selection: long }, 'zh', {
      saveSelection: selectionSaver(join(tmp, 'tmp'), () => new Date(2026, 10, 20, 9, 5, 7, 42)),
    })!;
    const file = join(tmp, 'tmp', 'selection-20261120-090507-042.txt');
    expect(line).toBe(`${HEAD}选中了一大段（2001 字），全文在 ${file}，用 read 读`);
    expect(existsSync(file) && readFileSync(file, 'utf8')).toBe(long);
    expect(formatUserContext({ app_running: true, selection: long }, 'zh')).toBe(`${HEAD}选中了：「${'乙'.repeat(2000)}…」`);
  });

  it('资料有路径给路径、没有给短 ID；订阅文章带短 ID；速递带日期', () => {
    expect(formatUserContext({ app_running: true, view: 'reader', book: { title: 'SICP', short_id: 'ab', path: '书/SICP.md' } }, 'zh'))
      .toBe(`${HEAD}阅读器；在读《SICP》（书/SICP.md）`);
    expect(formatUserContext({ app_running: true, view: 'home', digest: '2026-11-20' }, 'zh'))
      .toBe(`${HEAD}概览；2026-11-20 的速递`);
  });

  it('资料有摘录页时报高亮和笔记在哪；别的开着的标签列名字（去掉眼前这一页，最多 6 个）', () => {
    expect(formatUserContext({
      app_running: true, view: 'reader', book: { title: 'SICP', short_id: 'ab', path: '书/SICP.pdf', excerpts: '书/SICP 摘录.md' },
    }, 'zh')).toBe(`${HEAD}阅读器；在读《SICP》（书/SICP.pdf；用户的高亮和笔记在 书/SICP 摘录.md）`);
    expect(formatUserContext({
      app_running: true, view: 'document', page: { title: '甲', kind: '页面', path: 'T/甲.md' },
      open_tabs: [{ title: '甲', kind: '页面' }, { title: '乙', kind: '页面' }],
    }, 'zh')).toBe(`${HEAD}文档；页面「甲」（页面，T/甲.md）；还开着标签 「乙」`);
    const many = Array.from({ length: 8 }, (_, i) => ({ title: `p${i}`, kind: '页面' }));
    expect(formatUserContext({ app_running: true, open_tabs: many }, 'zh'))
      .toBe(`${HEAD}还开着标签 「p0」、「p1」、「p2」、「p3」、「p4」、「p5」 等 8 个`);
  });

  it('订阅文章那一屏有标题时只报一次，不先报屏名', () => {
    expect(formatUserContext({ app_running: true, view: 'feed_item', feed_item: { title: '今天的一条', short_id: '12345678' } }, 'zh'))
      .toBe(`${HEAD}订阅文章「今天的一条」（短 ID 12345678，用 check_feeds 读）`);
    expect(formatUserContext({ app_running: true, view: 'feed_item' }, 'zh')).toBe(`${HEAD}订阅文章`);
  });

  it('开着的应用：名字、一句话、工具名，提示先 tool_search 加载', () => {
    expect(formatUserContext({
      app_running: true,
      apps: [{ id: 'demo', name: '演示应用', summary: '看状态、做卡片', tools: ['demo_status', 'demo_make_card'] }],
    }, 'zh')).toBe(`${HEAD}开着应用「演示应用」（demo：看状态、做卡片），工具 demo_status、demo_make_card，先用 tool_search select:<工具名> 加载再调`);
  });

  it('英文', () => {
    expect(formatUserContext({ app_running: true, view: 'reader', book: { title: 'SICP', short_id: 'ab' }, topic: 'CS', topic_folder: 'CS' }, 'en'))
      .toBe('[Where the user is in the app right now, for reference only; their question may be unrelated] Reader; Topic "CS" (folder CS/); reading "SICP" (short ID ab)');
  });
});
