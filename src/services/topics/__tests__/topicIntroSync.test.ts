/**
 * topicIntroSync.test.ts — 「主题介绍.md」与主题页页头的状态双向同步，以及一次性升级（做过不重复）。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { parsePage } from '@/services/wiki/frontmatter';
import { serializeNativeTopic } from '@/services/wiki/nativeTopic';
import type { WikiIndex } from '@/services/wiki/wikiIndex';
import { syncTopicIntroStatuses, TOPIC_INTRO_REL } from '../topicIntro';
import { syncStatusesFromIntro, upgradeTopicIntro } from '../topicIntroSync';

const fs = vi.hoisted(() => ({
  files: new Map<string, string>(),
  settings: new Map<string, string>(),
  noteAppRewrite: vi.fn(async () => {}),
  commitWiki: vi.fn(async () => {}),
}));

vi.mock('@/services/wiki/wikiService', () => ({
  listTree: async () => [...fs.files.keys()].map(relPath => ({ relPath, name: relPath, isDir: false, mtimeMs: 1 })),
  readFile: async (_root: string, rel: string) => {
    const text = fs.files.get(rel);
    if (text === undefined) throw new Error(`not found: ${rel}`);
    return text;
  },
  writeFile: vi.fn(async (_root: string, rel: string, content: string) => { fs.files.set(rel, content); }),
  createFile: vi.fn(async (_root: string, rel: string, content: string) => { fs.files.set(rel, content); }),
  commitWiki: fs.commitWiki,
}));
vi.mock('@/services/wiki/pageAttribution', () => ({ noteAppRewrite: fs.noteAppRewrite }));
vi.mock('@/services/env', () => ({ isDesktop: () => true }));
vi.mock('@/services/api/inProcessDb', () => ({
  inProcessDb: async () => ({
    select: async (_sql: string, [key]: [string]) => (fs.settings.has(key) ? [{ value: fs.settings.get(key) }] : []),
    execute: async (_sql: string, [key, value]: [string, string]) => { fs.settings.set(key, value); },
  }),
}));

const topicFile = (status: string) => serializeNativeTopic({
  format: 'reading-topic', version: 1, head: `---\nstatus: ${status}\n---\n\n`,
  doc: { type: 'doc', content: [{ type: 'paragraph' }] },
});

/** 只要 byType.question：主题名、rel、页头状态 */
function index(topics: Array<{ title: string; status: string }>): WikiIndex {
  return {
    byType: { question: topics.map(topic => ({ rel: `${topic.title}/主题.md`, title: topic.title, status: topic.status })) },
  } as unknown as WikiIndex;
}

beforeEach(() => {
  fs.files.clear();
  fs.settings.clear();
  vi.clearAllMocks();
});

describe('app 里改状态 → 主题介绍那一行', () => {
  it('改括号；没有这一行补一行；文件不存在先建', async () => {
    fs.files.set(TOPIC_INTRO_REL, '# 主题介绍\n\n- [[美债]]（待研究）：一\n');
    await syncTopicIntroStatuses('/w', [{ title: '美债', status: '已回答' }, { title: 'AI', status: '部分回答' }]);
    expect(fs.files.get(TOPIC_INTRO_REL)).toBe('# 主题介绍\n\n- [[美债]]（阶段完成）：一\n- [[AI]]（研究中）：\n');

    fs.files.clear();
    await syncTopicIntroStatuses('/w', [{ title: 'AI', status: '未解答' }]);
    expect(fs.files.get(TOPIC_INTRO_REL)).toMatch(/- \[\[AI\]\]（待研究）：\n$/);
  });
});

describe('主题介绍被改了 → 主题页页头', () => {
  it('写了状态且与页头不同的改页头（只推指纹）；老格式的行、不认识的主题、状态相同的不动', async () => {
    fs.files.set(TOPIC_INTRO_REL, [
      '- [[美债]]（阶段完成）：一',
      '- [[AI]]：老格式',
      '- [[写作]]（研究中）：相同',
      '- [[不存在]]（阶段完成）：忽略',
    ].join('\n'));
    fs.files.set('美债/主题.md', topicFile('未解答'));
    fs.files.set('AI/主题.md', topicFile('未解答'));
    fs.files.set('写作/主题.md', topicFile('部分回答'));
    const before = new Map(fs.files);

    const changed = await syncStatusesFromIntro('/w', index([
      { title: '美债', status: '未解答' }, { title: 'AI', status: '未解答' }, { title: '写作', status: '部分回答' },
    ]));
    expect(changed).toEqual(['美债/主题.md']);
    expect(parsePage(fs.files.get('美债/主题.md')!).meta.status).toBe('已回答');
    expect(fs.files.get('AI/主题.md')).toBe(before.get('AI/主题.md'));
    expect(fs.files.get('写作/主题.md')).toBe(before.get('写作/主题.md'));
    expect(fs.noteAppRewrite).toHaveBeenCalledTimes(1);
    expect(fs.noteAppRewrite).toHaveBeenCalledWith('/w', '美债/主题.md', expect.anything(), expect.any(Function));
  });

  it('文件不在：什么都不改', async () => {
    fs.files.set('美债/主题.md', topicFile('未解答'));
    expect(await syncStatusesFromIntro('/w', index([{ title: '美债', status: '未解答' }]))).toEqual([]);
  });
});

describe('upgradeTopicIntro', () => {
  it('补上状态与缺的行、提交一次、记标记；做过的不重复', async () => {
    fs.files.set(TOPIC_INTRO_REL, '# 主题介绍\n\n- [[美债]]：一\n');
    const idx = index([{ title: '美债', status: '部分回答' }, { title: 'AI', status: '未解答' }]);
    expect(await upgradeTopicIntro('/w', idx)).toBe(true);
    expect(fs.files.get(TOPIC_INTRO_REL)).toBe('# 主题介绍\n\n- [[美债]]（研究中）：一\n- [[AI]]（待研究）：\n');
    expect(fs.commitWiki).toHaveBeenCalledTimes(1);
    expect(fs.settings.get('topic_intro_status_upgraded:/w')).toBeTruthy();

    // 标记在：用户之后删掉的行不会被补回来
    fs.files.set(TOPIC_INTRO_REL, '# 主题介绍\n');
    expect(await upgradeTopicIntro('/w', idx)).toBe(false);
    expect(fs.files.get(TOPIC_INTRO_REL)).toBe('# 主题介绍\n');
    expect(fs.commitWiki).toHaveBeenCalledTimes(1);
  });

  it('已经是新格式：不写盘不提交，照样记标记', async () => {
    fs.files.set(TOPIC_INTRO_REL, '- [[美债]]（研究中）：一\n');
    expect(await upgradeTopicIntro('/w', index([{ title: '美债', status: '部分回答' }]))).toBe(false);
    expect(fs.commitWiki).not.toHaveBeenCalled();
    expect(fs.settings.size).toBe(1);
  });
});
