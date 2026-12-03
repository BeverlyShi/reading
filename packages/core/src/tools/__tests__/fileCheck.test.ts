/**
 * 文件工具写完 wiki 里的 .md 之后的检查（checkWikiFile）：分页面 / 速递 / 组件三类，问题与改法逐条返回、不抛错；
 * 速递通过时给规范化的全文（角标换成完整 ID、补页头、沿用改前的 edited_by_user）。
 */

import { describe, it, expect } from 'vitest';

import { parseDigestFile } from '../digest.js';
import { checkTopicIntro, checkWikiFile, wikiFileKind } from '../fileCheck.js';
import { deps, feedItem } from './stubs.js';

describe('wikiFileKind', () => {
  it('页面、速递、组件分得开；隐藏目录里别的文件和非 .md 不查', () => {
    expect(wikiFileKind('大模型评测/评测方法.md')).toBe('page');
    expect(wikiFileKind('digests/2026-10-10.md')).toBe('digest');
    expect(wikiFileKind('.reading/components/timeline.md')).toBe('component');
    expect(wikiFileKind('.reading/trash/components/x.md')).toBeNull();
    expect(wikiFileKind('大模型评测/.cache/a.md')).toBeNull();
    expect(wikiFileKind('大模型评测/a.pdf')).toBeNull();
  });
});

describe('checkWikiFile：页面', () => {
  const d = deps();

  it('没问题 → 空', async () => {
    expect(await checkWikiFile('主题/笔记.md', '---\ncreated_at: 2026-11-18\n---\n\n正文一段\n', null, d)).toEqual({ problems: [], notes: [] });
  });

  it('页头写了 type: concept / entity → 让删掉（概念页、实体页已取消）', async () => {
    const concept = await checkWikiFile('主题/记忆.md', '---\ntype: concept\ncreated_at: 2026-12-03\n---\n\n正文一段\n', null, d);
    expect(concept.problems).toHaveLength(1);
    expect(concept.problems[0]).toContain('type: concept');
    expect(concept.problems[0]).toContain('删掉');
    const entity = await checkWikiFile('主题/OpenAI.md', '---\ntype: "entity"\n---\n\n正文\n', null, d, 'en');
    expect(entity.problems[0]).toContain('Concept and entity pages no longer exist');
    // 正文里提到 type: concept 不算
    expect((await checkWikiFile('主题/笔记.md', '---\ncreated_at: 2026-12-03\n---\n\n以前页头要写 type: concept\n', null, d)).problems).toEqual([]);
  });

  it('开头一级标题和文件名重复 → 让删掉', async () => {
    const check = await checkWikiFile('主题/笔记.md', '# 笔记\n\n正文\n', null, d);
    expect(check.problems).toHaveLength(1);
    expect(check.problems[0]).toMatch(/一级标题和页面名/);
  });

  it('改前就有的同名一级标题不报（主题介绍.md 开头的「# 主题介绍」）', async () => {
    const before = '# 主题介绍\n\n- [[甲]]（待研究）：\n';
    const after = '# 主题介绍\n\n- [[甲]]（研究中）：简介\n';
    expect((await checkWikiFile('主题介绍.md', after, before, d)).problems).toEqual([]);
  });

  it('模块代码块坏了 → 带写法提示', async () => {
    const check = await checkWikiFile('主题/笔记.md', '正文\n\n```reading-module {not json}\nx\n```\n', null, d);
    expect(check.problems.join('\n')).toMatch(/模块代码块格式不对/);
  });

  it('模块用了共享数据却没声明 data 权限 → 提醒补围栏属性', async () => {
    const module = '```reading-module {"version":1,"title":"进度","format":"react","id":"progress"}\n'
      + 'import { useTopicData } from "@/lib/reading-app"\nimport { EditableText } from "@/components/ui/editable-text"\n'
      + 'export default () => { const [p] = useTopicData("plan", {}); return <p><EditableText id="t">进度</EditableText>{String(p)}</p> }\n```';
    const check = await checkWikiFile('主题/笔记.md', `正文\n\n${module}\n`, null, d);
    expect(check.problems.join('\n')).toMatch(/"permissions": \["data"\]/);
  });

  it('改前有的行尾块 id 改后丢了 → 指出来', async () => {
    const check = await checkWikiFile('主题/笔记.md', '第一段\n', '第一段 ^ab12cd\n', d);
    expect(check.problems.join('\n')).toMatch(/\^ab12cd/);
  });
});

describe('checkWikiFile：速递', () => {
  const HOUR = 60 * 60 * 1000;
  const now = Date.now();
  const A = feedItem({ id: 'aaaa1111-full', feedId: 'f1', title: '模型发布', fetchedAt: now - 2 * HOUR });
  const writing = () => deps({
    listFeedFolders: async () => [{ id: 'd1', name: 'AI科技', position: 0 }],
    listDigests: async () => [],
    latestFeedItemFetchedAt: async () => now - 2 * HOUR,
    listFeedItemsFetchedBetween: async () => [A],
    findFeedItemsByIdPrefix: async prefix => [A].filter(item => item.id.startsWith(prefix)),
    listResearchTopics: async () => [],
  });
  const today = new Date(now);
  const pad = (n: number) => String(n).padStart(2, '0');
  const date = `${today.getFullYear()}-${pad(today.getMonth() + 1)}-${pad(today.getDate())}`;

  it('通过 → rewrite 带页头（generator builtin），角标换成完整 ID；改前用户改过的标记沿用', async () => {
    const before = `---\nkind: digest\nedited_by_user: true\n---\n旧的\n`;
    const check = await checkWikiFile(`digests/${date}.md`, '今天模型发布是主线[[feed:aaaa1111]]。\n', before, writing());
    expect(check.problems).toEqual([]);
    const { meta, body } = parseDigestFile(check.rewrite!, date);
    expect(meta.generator).toBe('builtin');
    expect(meta.editedByUser).toBe(true);
    expect(body).toContain('[[feed:aaaa1111-full]]');
    expect(check.notes.join('')).toMatch(/批注/);
  });

  it('不通过 → 只给问题，不给 rewrite', async () => {
    const check = await checkWikiFile(`digests/${date}.md`, '## 不存在的分类\n一句话\n', null, writing());
    expect(check.problems.length).toBeGreaterThan(0);
    expect(check.rewrite).toBeUndefined();
  });
});

describe('主题介绍.md', () => {
  const intro = (status: string) => `# 主题介绍\n\n说明一行。\n\n- [[学习]]（待研究）：关于 AI 学习\n- [[AI跟踪]]（${status}）：跟踪头部 AI 公司\n`;

  it('是单独一类，不跑页面检查（开头的「# 主题介绍」不算重复标题）', async () => {
    expect(wikiFileKind('主题介绍.md')).toBe('intro');
    expect(wikiFileKind('学习/主题介绍.md')).toBe('page');
    expect((await checkWikiFile('主题介绍.md', intro('研究中'), null, deps())).problems).toEqual([]);
  });

  it('括号里写了三种之外的状态：点出那一行，说只能写哪三种', async () => {
    const check = await checkWikiFile('主题介绍.md', intro('研究完成'), null, deps());
    expect(check.problems).toHaveLength(1);
    expect(check.problems[0]).toMatch(/「AI跟踪」那一行括号里写的是「研究完成」：只能写 待研究 \/ 研究中 \/ 阶段完成/);
  });

  it('只查这次新写、改过的行：原来就写错的行不报（免得顺手改用户没让改的）', async () => {
    const before = intro('研究完成');
    const after = before.replace('（待研究）：关于 AI 学习', '（研究中）：关于 AI 学习');
    expect((await checkWikiFile('主题介绍.md', after, before, deps())).problems).toEqual([]);
    const broken = before.replace('（待研究）：关于 AI 学习', '（进行中）：关于 AI 学习');
    const problems = (await checkWikiFile('主题介绍.md', broken, before, deps())).problems;
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/「学习」那一行/);
  });

  it('英文界面', () => {
    expect(checkTopicIntro(intro('Done'), 'en')[0]).toMatch(/\[\[AI跟踪\]\], the status in brackets is "Done"/);
  });
});
