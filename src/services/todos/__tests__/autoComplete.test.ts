// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type { QuestionStatus } from '@/services/wiki/frontmatter';
import { buildWikiIndex, type WikiIndex } from '@/services/wiki/wikiIndex';
import { detectStageDone, type StatusBaseline } from '../autoComplete';

async function indexOf(topics: Record<string, QuestionStatus>): Promise<WikiIndex> {
  const files: Record<string, string> = {
    'concepts/概念.md': '---\nstatus: 已回答\n---\n',
  };
  for (const [title, status] of Object.entries(topics)) files[`questions/${title}.md`] = `---\nstatus: ${status}\n---\n`;
  return buildWikiIndex({
    listTree: async () => Object.keys(files).map(relPath => ({ relPath, name: relPath, isDir: false, mtimeMs: 1 })),
    readFile: async rel => files[rel],
  });
}

/** 依次喂一串索引，返回每一轮跳到阶段完成的主题标题 */
async function run(steps: Array<{ root?: string; topics: Record<string, QuestionStatus> }>): Promise<string[][]> {
  let baseline: StatusBaseline | null = null;
  const out: string[][] = [];
  for (const step of steps) {
    const result = detectStageDone(baseline, step.root ?? '/wiki', await indexOf(step.topics));
    baseline = result.baseline;
    out.push(result.jumped.map(page => page.title).sort());
  }
  return out;
}

describe('detectStageDone', () => {
  it('第一次拿到索引只记基线，已是阶段完成的不动作', async () => {
    expect(await run([{ topics: { 甲: '已回答', 乙: '部分回答' } }])).toEqual([[]]);
  });

  it('从非阶段完成跳到阶段完成才算；没变化的轮次不重复触发', async () => {
    expect(await run([
      { topics: { 甲: '部分回答', 乙: '未解答', 丙: '部分回答' } },
      { topics: { 甲: '已回答', 乙: '已回答', 丙: '部分回答' } },
      { topics: { 甲: '已回答', 乙: '已回答', 丙: '部分回答' } },
    ])).toEqual([[], ['乙', '甲'], []]);
  });

  it('重开不撤销；重开后再次阶段完成会再触发一次', async () => {
    expect(await run([
      { topics: { 甲: '部分回答' } },
      { topics: { 甲: '已回答' } },
      { topics: { 甲: '部分回答' } },
      { topics: { 甲: '已回答' } },
    ])).toEqual([[], ['甲'], [], ['甲']]);
  });

  it('手动取消勾选后不会再被勾回：状态一直是阶段完成就没有跳变', async () => {
    expect(await run([
      { topics: { 甲: '部分回答' } },
      { topics: { 甲: '已回答' } },
      // 这期间用户在待办里手动取消了勾选，索引又刷了几轮
      { topics: { 甲: '已回答' } },
      { topics: { 甲: '已回答', 乙: '未解答' } },
    ])).toEqual([[], ['甲'], [], []]);
  });

  it('主题改名（旧 rel 消失、新 rel 出现）不算跳变，即便新名字下已是阶段完成', async () => {
    expect(await run([
      { topics: { 甲: '已回答', 乙: '部分回答' } },
      { topics: { 甲改名: '已回答', 乙: '部分回答' } },
      { topics: { 甲改名: '已回答', 乙改名: '已回答' } },
    ])).toEqual([[], [], []]);
  });

  it('某页这一轮读失败缺席、下一轮回来，只当新页记基线', async () => {
    expect(await run([
      { topics: { 甲: '部分回答' } },
      { topics: {} },
      { topics: { 甲: '已回答' } },
    ])).toEqual([[], [], []]);
  });

  it('换根重置基线：新根第一次只记基线', async () => {
    expect(await run([
      { root: '/a', topics: { 甲: '部分回答' } },
      { root: '/b', topics: { 甲: '已回答' } },
      { root: '/b', topics: { 甲: '已回答', 乙: '已回答' } },
      { root: '/a', topics: { 甲: '已回答' } },
    ])).toEqual([[], [], [], []]);
  });

  it('只看主题：别的页面的状态字段不算', async () => {
    const index = await indexOf({ 甲: '部分回答' });
    const { baseline } = detectStageDone(null, '/wiki', index);
    expect([...baseline.statuses.keys()]).toEqual(['questions/甲.md']);
  });
});
