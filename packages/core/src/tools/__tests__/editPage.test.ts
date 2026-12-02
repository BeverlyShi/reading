/**
 * edit_page：页面正文的两个动作（建页 / 改页：精确替换、追加、整页重写、改模块）；删页在 manage_files。
 *
 * 覆盖：六动作各走一次；每条硬校验各一例（正文写页头、悬空链接给候选、块 id 丢失指出是哪一个、
 * old_text 零命中与多命中、概念页已存在、标题全库唯一、摘录只读、主题文件没有正文）；
 * 三种 warning（提到已有页却没加链接、总结页没链到概念实体、新建概念页有近似标题）；
 * set_meta 已下架（调了回一句指路）；
 * 重名定位（同名不同类型靠 kind 限定、同名同类型列所属与关联并认路径、无关联列修改时间与第一句）；
 * create 的 folder 落进主题里的文件夹（不存在就拒、指去 mkdir）；delete 已挪走。写入一律走桩，断言的是**发给 app 的落盘参数与回给模型的话**。
 */

import { describe, it, expect, vi } from 'vitest';

import { editPage } from '../editPage.js';
import type { McpToolDeps } from '../types.js';
import { book, deps, wikiPage } from './stubs.js';

const books = [
  book({ id: 'b3f2a1cafe', title: 'Writing effective tools', format: 'article' }),
  book({ id: 'b9c11beef0', title: '另一篇原文', format: 'article' }),
];

const pages = [
  // 「另一篇原文」收在 Harness 下（老调法「总结页 + book」按它找主题）
  wikiPage({ rel: 'questions/Harness.md', type: 'question', status: '未解答', materialBookIds: ['b9c11beef0'] }),
  wikiPage({ rel: 'sources/Writing effective tools.md', type: 'source', bookId: 'b3f2a1cafe' }),
  wikiPage({ rel: 'concepts/工具描述即提示词.md', type: 'concept', bookIds: ['b3f2a1cafe'], topic: 'Harness' }),
  wikiPage({ rel: 'entities/Anthropic.md', type: 'entity', bookIds: ['b3f2a1cafe'], topic: 'Harness' }),
  wikiPage({ rel: 'questions/工具设计.md', type: 'question', status: '研究中' }),
  wikiPage({ rel: '输出/评测记录.md', type: 'output', topic: 'Harness' }),
  wikiPage({ rel: 'excerpts/Writing effective tools 摘录.md', type: 'excerpt', bookId: 'b3f2a1cafe' }),
];

const HEAD = '---\ncreated_at: 2026-09-01\nbook_id: b3f2a1cafe\nrelations:\n  parent: []\n---\n';

/** 总结页：两段都带行尾块 id，正文里提到了概念页的标题但没加 [[ ]] */
const SOURCE_TEXT = `${HEAD}\n工具描述即提示词是这篇文章的主张。 ^ab12cd\n\n写工具要像写提示词一样打磨。 ^ef34gh\n`;

const TEXTS: Record<string, string> = {
  'sources/Writing effective tools.md': SOURCE_TEXT,
  'concepts/工具描述即提示词.md': '---\ncreated_at: 2026-09-01\nrelations:\n  parent:\n    - Harness\n---\n\n把工具描述当提示词打磨。\n',
  'entities/Anthropic.md': '---\ncreated_at: 2026-09-01\nrelations:\n  parent:\n    - Harness\n---\n\n做 Claude 的公司。\n',
  '输出/评测记录.md': '---\nrelations:\n  parent:\n    - Harness\n---\n\n评测跑了三轮。\n',
  'excerpts/Writing effective tools 摘录.md': `${HEAD}\n摘的一段。 ^zz99yy\n`,
};

/** 一套会真的记账的写入桩：写完的内容回到 readWikiPage，回执读的就是「磁盘上那一份」 */
function writing(patch: Partial<McpToolDeps> = {}) {
  const disk = { ...TEXTS };
  const createWikiPage = vi.fn(async (input: { kind: string; title?: string; body: string }) => {
    const dir = { output: '输出', source: 'sources', concept: 'concepts', entity: 'entities' }[input.kind] ?? '';
    const title = input.title ?? 'Writing effective tools';
    const rel = `${dir}/${title}.md`;
    disk[rel] = `---\ncreated_at: 2026-09-02\n---\n\n${input.body}\n`;
    return { rel, title };
  });
  const writeWikiPage = vi.fn(async (rel: string, content: string) => { disk[rel] = content; });
  const all = deps({
    listBooks: async () => books,
    listWikiPages: async () => pages,
    readWikiPage: async rel => disk[rel] ?? '',
    createWikiPage,
    writeWikiPage,
    ...patch,
  });
  return { deps: all, disk, createWikiPage, writeWikiPage };
}

type Receipt = {
  action: string;
  page: string;
  kind: string;
  path: string;
  frontmatter: string;
  committed: boolean;
  warnings?: string[];
  affected_pages?: string[];
  note: string;
};

describe('入口', () => {
  it('action 认不出来就把两个动作与各自要传什么都列出来；delete 指去 manage_files', async () => {
    const { deps: d, writeWikiPage } = writing();
    await expect(editPage({}, d))
      .rejects.toThrow(/edit_page 缺少 action 参数（必传）[\s\S]*create（新建页面[\s\S]*edit（改已有页面/);
    await expect(editPage({ action: 'delete', title: 'Anthropic' }, d)).rejects.toThrow(/manage_files 的 delete/);
    expect(writeWikiPage).not.toHaveBeenCalled();
    await expect(editPage({ action: '改一下' }, d)).rejects.toThrow(/认不出来/);
  });

  it('改名前的老动作与 page 参数照收，回执里说一句新写法；set_meta 已下架', async () => {
    const { deps: d, writeWikiPage } = writing();
    const appended = await editPage({ action: 'append', page: 'Anthropic', body: '补一段。' }, d) as Receipt & { renamed: string };
    expect(writeWikiPage.mock.calls[0][1]).toContain('补一段。');
    expect(appended.renamed).toMatch(/append \/ replace \/ edit_module 已并进 edit/);
    const replaced = await editPage({ action: 'replace', page: 'Anthropic', body: '整页重写。' }, d) as Receipt & { renamed: string };
    expect(writeWikiPage.mock.calls[1][1]).toMatch(/\n整页重写。\n$/);
    expect(replaced.renamed).toBeTruthy();
    const edited = await editPage({ action: 'edit', page: 'Anthropic', old_text: '整页重写。', new_text: '改过。' }, d) as Receipt & { renamed: string };
    expect(edited.renamed).toMatch(/page 参数已改名 title/);
    await expect(editPage({ action: 'set_meta', page: 'Anthropic', topic: 'Harness' }, d))
      .rejects.toThrow(/set_meta 已下架[\s\S]*manage_files 的 move[\s\S]*\[\[链接\]\]/);
  });

  it('edit 每次只用一种用法，混着传就拒；position 只认 end', async () => {
    const { deps: d, writeWikiPage } = writing();
    await expect(editPage({ action: 'edit', title: 'Anthropic', position: 'end', rewrite: true, new_text: 'x' }, d))
      .rejects.toThrow(/edit 每次只用一种用法，这次同时传了 rewrite \/ position/);
    await expect(editPage({ action: 'edit', title: 'Anthropic', position: 'start', new_text: 'x' }, d))
      .rejects.toThrow(/position「start」认不出来/);
    expect(writeWikiPage).not.toHaveBeenCalled();
  });

  it('无头侧误接（app 独有的依赖缺席）时说清要 app 在跑，不按「app 没开」降级', async () => {
    await expect(editPage({ action: 'edit', title: 'X' }, deps())).rejects.toThrow(/要由 Reading app 执行/);
  });
});

describe('create', () => {
  it('老调法「总结页 + book」并入页面：主题取资料所在主题、标题默认资料标题、正文开头补资料链接', async () => {
    const { deps: d, createWikiPage } = writing();
    const result = await editPage({
      action: 'create', kind: '总结页', book: 'b_b9c11b', body: '这篇讲怎么给 agent 写工具。',
    }, d) as Receipt;

    expect(createWikiPage).toHaveBeenCalledWith({
      kind: 'output', title: '另一篇原文', topic: 'Harness', body: '[[book:b9c11beef0]]\n\n这篇讲怎么给 agent 写工具。',
    });
    expect(createWikiPage).not.toHaveBeenCalledWith(expect.objectContaining({ kind: 'source' }));
    expect(result).toMatchObject({ action: 'create', kind: '页面', committed: true });
    expect(result.frontmatter).toContain('created_at');
    expect(result.note).toContain('总结页已并入页面');
    expect(result.note).toContain('已提交');
  });

  it('老调法「总结页 + book」：原文还没归类、也没传 topic → 拒绝，说清怎么办', async () => {
    const { deps: d, createWikiPage } = writing();
    await expect(editPage({
      action: 'create', kind: '总结页', book: 'Writing effective tools', body: '再写一份',
    }, d)).rejects.toThrow(/「Writing effective tools」还没归类[\s\S]*topic[\s\S]*manage_files/);
    expect(createWikiPage).not.toHaveBeenCalled();
  });

  it('页面：kind 不传，必传 title + topic；books 里正文开头没链到的资料补一行链接，已链到的不重复补', async () => {
    const { deps: d, createWikiPage } = writing();
    const result = await editPage({
      action: 'create', title: '设计原则', topic: 'harness',
      books: ['b_b3f2a1', '另一篇原文'], body: '先读 [[book:b9c11beef0]] 再写。',
    }, d) as Receipt;
    expect(createWikiPage).toHaveBeenCalledWith({
      kind: 'output', title: '设计原则', topic: 'Harness', body: '[[book:b3f2a1cafe]]\n\n先读 [[book:b9c11beef0]] 再写。',
    });
    expect(result.kind).toBe('页面');

    await expect(editPage({ action: 'create', kind: '页面', title: '缺主题', body: '正文' }, writing().deps))
      .rejects.toThrow(/缺少 topic 参数/);
    await expect(editPage({ action: 'create', kind: '页面', topic: 'Harness', body: '正文' }, writing().deps))
      .rejects.toThrow(/缺少 title 参数/);
  });

  it('同名页面已经有了（哪怕是老的概念页）→ 拒绝，指去 edit', async () => {
    const { deps: d } = writing();
    await expect(editPage({
      action: 'create', title: '工具描述即提示词', topic: 'Harness', body: '正文',
    }, d)).rejects.toThrow(/已经有一张叫「工具描述即提示词」的页面了[\s\S]*action="edit"/);
  });

  it('旧值「概念」「实体」「概念页」「实体页」静默当页面：一律走 output，books 写成正文开头的书引用行', async () => {
    const { deps: d, createWikiPage } = writing();
    const result = await editPage({
      action: 'create', kind: '概念页', title: '上下文工程', topic: 'harness', books: ['b_b3f2a1', '另一篇原文'], body: '正文',
    }, d) as Receipt;
    expect(createWikiPage).toHaveBeenCalledWith({
      kind: 'output', title: '上下文工程', topic: 'Harness', body: '[[book:b3f2a1cafe]] [[book:b9c11beef0]]\n\n正文',
    });
    expect(result.kind).toBe('页面');

    for (const kind of ['概念', '实体', '实体页', '总结']) {
      const { deps: d2, createWikiPage: create2 } = writing();
      await editPage({ action: 'create', kind, title: 'OpenAI', topic: 'Harness', body: '正文' }, d2);
      expect(create2).toHaveBeenCalledWith({ kind: 'output', title: 'OpenAI', topic: 'Harness', body: '正文' });
    }
  });

  it('主题总结（老说法）：topic 模糊匹配到那个主题，标题与归属一起交给 app', async () => {
    const { deps: d, createWikiPage } = writing();
    const result = await editPage({
      action: 'create', kind: '主题总结', title: '设计原则', topic: 'harness', body: '# 设计原则\n\n先读再写。',
    }, d) as Receipt;

    // 开头那行一级标题与页面名重复，落盘前就去掉了
    expect(createWikiPage).toHaveBeenCalledWith({
      kind: 'output', title: '设计原则', topic: 'Harness', body: '先读再写。',
    });
    expect(result.kind).toBe('页面');
  });

  it('kind 的老说法「主题总结」「主题页」「文档」照认成页面', async () => {
    for (const kind of ['主题总结', '主题页', '文档']) {
      const { deps: d, createWikiPage } = writing();
      const result = await editPage({ action: 'create', kind, title: '设计原则', topic: 'harness', body: '正文' }, d) as Receipt;
      expect(createWikiPage).toHaveBeenCalledWith(expect.objectContaining({ kind: 'output' }));
      expect(result.kind).toBe('页面');
    }
  });

  it('主题不存在 → 给候选，不自动建', async () => {
    const { deps: d, createWikiPage } = writing();
    await expect(editPage({
      action: 'create', kind: '主题页', title: '设计原则', topic: 'Harnes 设计', body: '正文',
    }, d)).rejects.toThrow(/主题[\s\S]*Harness/);
    expect(createWikiPage).not.toHaveBeenCalled();
  });

  it('标题被别的类型占了也拒：页面标题全库唯一', async () => {
    const { deps: d } = writing();
    await expect(editPage({
      action: 'create', kind: '主题页', title: 'Anthropic', topic: 'Harness', body: '正文',
    }, d)).rejects.toThrow(/已经有一张叫「Anthropic」的页面了，页面标题全库唯一/);
  });

  it('非法字符、保留名、过长的标题都拒', async () => {
    const { deps: d } = writing();
    const base = { action: 'create', kind: '概念页', topic: 'Harness', body: '正文' };
    await expect(editPage({ ...base, title: 'a/b' }, d)).rejects.toThrow(/不合法/);
    await expect(editPage({ ...base, title: 'CLAUDE' }, d)).rejects.toThrow(/规范文件/);
    await expect(editPage({ ...base, title: '长'.repeat(81) }, d)).rejects.toThrow(/最多 80 个字/);
  });

  it('概念页一定属于一个主题：没给 topic 就拒；主题不存在给候选、不落盘', async () => {
    const { deps: d, createWikiPage } = writing();
    await expect(editPage({
      action: 'create', kind: '概念页', title: '上下文工程', books: ['b_b3f2a1'], body: '正文',
    }, d)).rejects.toThrow(/topic/);
    await expect(editPage({
      action: 'create', kind: '实体页', title: 'OpenAI', topic: 'Harnes 设计', body: '正文',
    }, d)).rejects.toThrow(/主题[\s\S]*Harness/);
    expect(createWikiPage).not.toHaveBeenCalled();
  });

  it('摘录与主题各有各的拒绝话术', async () => {
    const { deps: d } = writing();
    await expect(editPage({ action: 'create', kind: '摘录', body: '正文' }, d))
      .rejects.toThrow(/摘录页只读/);
    await expect(editPage({ action: 'create', kind: '主题', body: '正文' }, d))
      .rejects.toThrow(/主题没有正文[\s\S]*manage_topics/);
  });

  it('新建页面时有近似标题不再提醒（近似标题那条 warning 已删）', async () => {
    const { deps: d } = writing();
    const result = await editPage({
      action: 'create', title: '工具描述', topic: 'Harness', body: '正文',
    }, d) as Receipt;
    expect(result.warnings).toBeUndefined();
  });
});

describe('硬校验：正文的三条底线', () => {
  it('正文里写了 `---` 页头块 → 拒绝，换主题指路 manage_files move', async () => {
    const { deps: d, writeWikiPage } = writing();
    await expect(editPage({
      action: 'edit', position: 'end',
      title: '工具描述即提示词',
      new_text: '---\nbook_ids:\n  - b9c11beef0\n---\n\n新的一段',
    }, d)).rejects.toThrow(/不能写 `---` 页头块[\s\S]*manage_files 的 move/);
    expect(writeWikiPage).not.toHaveBeenCalled();
  });

  it('分割线不算页头：`---` 夹在段落之间照写不误', async () => {
    const { deps: d, writeWikiPage } = writing();
    await editPage({ action: 'edit', position: 'end', title: 'Anthropic', new_text: '一段\n\n---\n\n另一段' }, d);
    expect(writeWikiPage.mock.calls[0][1]).toContain('---\n\n另一段');
  });

  it('链到不存在的页 → 拒绝并给最接近的候选', async () => {
    const { deps: d, writeWikiPage } = writing();
    await expect(editPage({
      action: 'edit', position: 'end', title: 'Anthropic', new_text: '见 [[工具描述即提示]]。',
    }, d)).rejects.toThrow(/不存在的页面「工具描述即提示」[\s\S]*工具描述即提示词/);
    expect(writeWikiPage).not.toHaveBeenCalled();
  });

  it('代码块里的 [[…]] 与 [[book:…]] 都不当页面链接', async () => {
    const { deps: d, writeWikiPage } = writing();
    await editPage({
      action: 'edit', position: 'end',
      title: 'Anthropic',
      new_text: '```\n[[不存在的页]]\n```\n\n出处见 [[book:b3f2a1cafe]]。',
    }, d);
    expect(writeWikiPage).toHaveBeenCalled();
  });

  it('edit 丢了行尾块 id → 拒绝并指出少了哪一个', async () => {
    const { deps: d, writeWikiPage } = writing();
    await expect(editPage({
      action: 'edit',
      title: 'Writing effective tools',
      old_text: '工具描述即提示词是这篇文章的主张。 ^ab12cd',
      new_text: '工具描述即提示词是这篇文章的主张。',
    }, d)).rejects.toThrow(/少了 1 个行尾块 id：\^ab12cd/);
    expect(writeWikiPage).not.toHaveBeenCalled();
  });

  it('replace 整页重写同样不许丢块 id', async () => {
    const { deps: d } = writing();
    await expect(editPage({
      action: 'edit', rewrite: true, title: 'Writing effective tools', new_text: '重写过的一整页。',
    }, d)).rejects.toThrow(/\^ab12cd[\s\S]*\^ef34gh|少了 2 个行尾块 id/);
  });
});

describe('edit / append / replace', () => {
  it('唯一命中就替换那一段，页头与别的段落逐字保留', async () => {
    const { deps: d, writeWikiPage } = writing();
    const result = await editPage({
      action: 'edit',
      title: 'Writing effective tools',
      old_text: '写工具要像写提示词一样打磨。 ^ef34gh',
      new_text: '写工具就是写提示词，描述要反复打磨。 ^ef34gh',
    }, d) as Receipt;

    const [rel, content] = writeWikiPage.mock.calls[0];
    expect(rel).toBe('sources/Writing effective tools.md');
    expect(content.startsWith(HEAD)).toBe(true);
    expect(content).toContain('工具描述即提示词是这篇文章的主张。 ^ab12cd');
    expect(content).toContain('写工具就是写提示词，描述要反复打磨。 ^ef34gh');
    expect(result.note).toContain('别整页重写');
  });

  it('old_text 一次都没命中 → 让它先 browse_topics 读全文', async () => {
    const { deps: d } = writing();
    await expect(editPage({
      action: 'edit', title: 'Writing effective tools', old_text: '凭印象写的一句', new_text: '新的',
    }, d)).rejects.toThrow(/一次都没命中[\s\S]*browse_topics/);
  });

  it('old_text 命中多次 → 报命中次数，让它把前后文一起抄进来', async () => {
    const { deps: d } = writing();
    await expect(editPage({
      action: 'edit', title: 'Writing effective tools', old_text: '工具', new_text: '工具们',
    }, d)).rejects.toThrow(/命中了 2 次/);
  });

  it('替换里的 $& 不会被当成正则替换符', async () => {
    const { deps: d, writeWikiPage } = writing();
    await editPage({
      action: 'edit', title: 'Anthropic', old_text: '做 Claude 的公司。', new_text: '$& 做 Claude 的公司。',
    }, d);
    expect(writeWikiPage.mock.calls[0][1]).toContain('$& 做 Claude 的公司。');
  });

  it('append 只在末尾加一段，原有正文一个字不动', async () => {
    const { deps: d, writeWikiPage } = writing();
    const result = await editPage({ action: 'edit', position: 'end', title: 'Anthropic', new_text: '2026 年发布了 Claude Code。' }, d) as Receipt;
    const content = writeWikiPage.mock.calls[0][1];
    expect(content).toContain('做 Claude 的公司。\n\n2026 年发布了 Claude Code。\n');
    expect(result.note).toContain('原有正文一个字没动');
  });

  it('replace 整页重写，回执点名这一版覆盖了全部正文', async () => {
    const { deps: d, writeWikiPage } = writing();
    const result = await editPage({ action: 'edit', rewrite: true, title: 'Anthropic', new_text: '重写过的一整页。' }, d) as Receipt;
    const content = writeWikiPage.mock.calls[0][1];
    expect(content).toContain('重写过的一整页。');
    expect(content).not.toContain('做 Claude 的公司。');
    expect(result.note).toContain('整页重写');
  });
});

describe('正文里引原文：短 ID 写盘前换成完整 ID', () => {
  it('create：[[book:短ID]] 与引用块 src=book:短ID 都换成完整 ID，别名与位置参数原样留着', async () => {
    const { deps: d, createWikiPage } = writing();
    await editPage({
      action: 'create', kind: '概念页', title: '上下文工程', topic: 'Harness',
      body: '见 [[book:b_b3f2a1]] 与 [[book:B_B9C11B|另一篇]]，原话 [[book:b_b3f2a1?pos=abc]]。\n\n:::excerpt{src=book:b_b9c11b pos=x}\n引的一段\n:::',
    }, d);
    const body = createWikiPage.mock.calls[0][0].body;
    expect(body).toContain('[[book:b3f2a1cafe]]');
    expect(body).toContain('[[book:b9c11beef0|另一篇]]');
    expect(body).toContain('[[book:b3f2a1cafe?pos=abc]]');
    expect(body).toContain(':::excerpt{src=book:b9c11beef0 pos=x}');
    expect(body).not.toMatch(/book:b_/i);
  });

  it('已是完整 ID 的原样留着；对不上任何原文的短 ID / 乱写的 ID 直接拒，什么都不落盘', async () => {
    const { deps: d, createWikiPage, writeWikiPage } = writing();
    await editPage({ action: 'edit', position: 'end', title: 'Anthropic', new_text: '另见 [[book:b9c11beef0]]。' }, d);
    expect(writeWikiPage.mock.calls[0][1]).toContain('[[book:b9c11beef0]]');

    await expect(editPage({
      action: 'create', kind: '概念页', title: '上下文工程', topic: 'Harness', body: '见 [[book:b_ffffff]]。',
    }, d)).rejects.toThrow(/没有短 ID 为「b_ffffff」的资料/);
    await expect(editPage({ action: 'edit', position: 'end', title: 'Anthropic', new_text: '见 [[book:Writing effective tools]]。' }, d))
      .rejects.toThrow(/不是任何一份资料的 ID[\s\S]*b_xxxxxx/);
    expect(createWikiPage).not.toHaveBeenCalled();
    expect(writeWikiPage).toHaveBeenCalledTimes(1);
  });

  it('edit / replace 同样展开；页面里本来就有的旧引用（书已删）原样抄回不拦', async () => {
    const { deps: d, disk, writeWikiPage } = writing();
    disk['entities/Anthropic.md'] = '---\nrelations:\n  parent:\n    - Harness\n---\n\n做 Claude 的公司。[[book:gone-book-id]]\n';
    await editPage({ action: 'edit', title: 'Anthropic', old_text: '做 Claude 的公司。', new_text: '做 Claude 的公司，见 [[book:b_b3f2a1]]。' }, d);
    expect(writeWikiPage.mock.calls[0][1]).toContain('见 [[book:b3f2a1cafe]]。[[book:gone-book-id]]');

    await editPage({ action: 'edit', rewrite: true, title: 'Anthropic', new_text: '重写，仍引 [[book:gone-book-id]] 和 [[book:b_b9c11b]]。' }, d);
    expect(writeWikiPage.mock.calls[1][1]).toContain('重写，仍引 [[book:gone-book-id]] 和 [[book:b9c11beef0]]。');
  });
});

describe('开头的一级标题：与页面名同名才去掉，其余一级标题照常保留', () => {
  it('create 时与页面名相同 → 去掉，note 里说明', async () => {
    const { deps: d, createWikiPage } = writing();
    const result = await editPage({
      action: 'create', kind: '概念页', title: '上下文工程', topic: 'Harness', body: '#  上下文工程 \n\n正文。',
    }, d) as Receipt;
    expect(createWikiPage).toHaveBeenCalledWith(expect.objectContaining({ body: '正文。' }));
    expect(result.note).toContain('正文开头的一级标题已去掉');
  });

  it('create 时与页面名不同 → 原样保留一级标题，不出 note', async () => {
    const { deps: d, createWikiPage } = writing();
    const result = await editPage({
      action: 'create', kind: '主题总结', title: '设计原则', topic: 'harness', body: '# 先读再写\n\n正文。',
    }, d) as Receipt;
    expect(createWikiPage).toHaveBeenCalledWith(expect.objectContaining({ body: '# 先读再写\n\n正文。' }));
    expect(result.note ?? '').not.toContain('一级标题');
  });

  it('create 落盘的名字与预期不同时，以最终的名字为准再修一次（原文链接行照旧保留）', async () => {
    // 桩模拟撞名：要建「设计原则」，app 落成了「设计原则 2」
    let disk: Record<string, string> = {};
    const renamed = vi.fn(async (input: { body: string }) => {
      disk['输出/设计原则 2.md'] = `---\ncreated_at: 2026-09-02\n---\n\n${input.body}\n`;
      return { rel: '输出/设计原则 2.md', title: '设计原则 2' };
    });
    const w = writing({ createWikiPage: renamed });
    disk = w.disk;
    const result = await editPage({
      action: 'create', kind: '页面', title: '设计原则', topic: 'Harness', books: ['b_b3f2a1'], body: '# 设计原则 2\n\n正文。',
    }, w.deps) as Receipt;
    expect(renamed).toHaveBeenCalledWith(expect.objectContaining({ body: '[[book:b3f2a1cafe]]\n\n# 设计原则 2\n\n正文。' }));
    expect(disk['输出/设计原则 2.md']).toBe('---\ncreated_at: 2026-09-02\n---\n\n[[book:b3f2a1cafe]]\n\n正文。\n');
    expect(result.note).toContain('已去掉');
  });

  it('replace / append / edit 也按页面名修正最终正文', async () => {
    const replaced = writing();
    const r1 = await editPage({ action: 'edit', rewrite: true, title: 'Anthropic', new_text: '# anthropic\n\n重写过的一整页。' }, replaced.deps) as Receipt;
    expect(replaced.writeWikiPage.mock.calls[0][1]).toMatch(/---\n\n重写过的一整页。\n$/);
    expect(r1.note).toContain('已去掉');

    const edited = writing();
    const r2 = await editPage({
      action: 'edit', title: 'Anthropic', old_text: '做 Claude 的公司。', new_text: '# 公司简介\n\n做 Claude 的公司。',
    }, edited.deps) as Receipt;
    expect(edited.writeWikiPage.mock.calls[0][1]).toContain('\n# 公司简介\n\n做 Claude 的公司。');
    expect(r2.note ?? '').not.toContain('一级标题');

    const appended = writing({ readWikiPage: async () => '---\na: 1\n---\n' });
    const r3 = await editPage({ action: 'edit', position: 'end', title: 'Anthropic', new_text: '# Anthropic\n\n补一段。' }, appended.deps) as Receipt;
    expect(appended.writeWikiPage.mock.calls[0][1]).toBe('---\na: 1\n---\n\n补一段。\n');
    expect(r3.note).toContain('已去掉');
  });

  it('没写一级标题就一个字不改，note 里也不提', async () => {
    const { deps: d, writeWikiPage } = writing();
    const result = await editPage({ action: 'edit', rewrite: true, title: 'Anthropic', new_text: '## 小节\n\n正文。' }, d) as Receipt;
    expect(writeWikiPage.mock.calls[0][1]).toContain('\n## 小节\n\n正文。\n');
    expect(result.note).not.toContain('一级标题');
  });
});

describe('create · folder（主题里的文件夹）', () => {
  const folderPages = [
    ...pages,
    wikiPage({ rel: '大模型评测/主题.md', type: 'question', title: '大模型评测', status: '未解答' }),
  ];
  const listWikiEntries = async (dir: string) => (dir === '大模型评测'
    ? [{ rel: '大模型评测/论文', isDir: true, size: 0, mtimeMs: 0 }, { rel: '大模型评测/主题.md', isDir: false, size: 10, mtimeMs: 0 }]
    : []);

  it('folder 存在：交给 app 的 dir 是相对 wiki 根的路径；主题名写进 folder 也照收', async () => {
    const { deps: d, createWikiPage } = writing({ listWikiPages: async () => folderPages, listWikiEntries });
    await editPage({ action: 'create', topic: '大模型评测', folder: '论文', title: '读后感一', body: '正文。' }, d);
    expect(createWikiPage).toHaveBeenLastCalledWith(expect.objectContaining({ topic: '大模型评测', dir: '大模型评测/论文' }));
    await editPage({ action: 'create', topic: '大模型评测', folder: '大模型评测/论文', title: '读后感二', body: '正文。' }, d);
    expect(createWikiPage).toHaveBeenLastCalledWith(expect.objectContaining({ dir: '大模型评测/论文' }));
  });

  it('不传 folder：不带 dir，建在主题根', async () => {
    const { deps: d, createWikiPage } = writing({ listWikiPages: async () => folderPages, listWikiEntries });
    await editPage({ action: 'create', topic: '大模型评测', title: '读后感三', body: '正文。' }, d);
    expect(createWikiPage.mock.calls[0][0]).not.toHaveProperty('dir');
  });

  it('folder 不存在：拒绝并指去 manage_files 的 mkdir，不落盘', async () => {
    const { deps: d, createWikiPage } = writing({ listWikiPages: async () => folderPages, listWikiEntries });
    await expect(editPage({ action: 'create', topic: '大模型评测', folder: '笔记', title: '读后感四', body: '正文。' }, d))
      .rejects.toThrow(/没有文件夹「笔记」[\s\S]*manage_files 的 mkdir（path="大模型评测\/笔记"）/);
    expect(createWikiPage).not.toHaveBeenCalled();
  });
});

describe('只读的两种页面', () => {
  it('摘录页：拒绝并解释为什么只读', async () => {
    const { deps: d } = writing();
    await expect(editPage({
      action: 'edit', title: 'Writing effective tools 摘录', old_text: '摘的一段。', new_text: '改过的',
    }, d)).rejects.toThrow(/摘录页，只读[\s\S]*阅读器/);
  });

  it('主题文件：说清它没有正文，状态与改名走 manage_topics', async () => {
    const { deps: d } = writing();
    await expect(editPage({ action: 'edit', position: 'end', title: 'Harness', new_text: '一段' }, d))
      .rejects.toThrow(/主题文件没有正文[\s\S]*manage_topics/);
  });

  it('页面不存在 → 如实说没有这一页（名字只差一个字的按模糊命中处理）', async () => {
    const { deps: d, writeWikiPage } = writing();
    await expect(editPage({ action: 'edit', position: 'end', title: '查无此页', new_text: '一段' }, d))
      .rejects.toThrow(/没有叫「查无此页」的页面/);
    await editPage({ action: 'edit', position: 'end', title: 'Anthropi', new_text: '一段' }, d);
    expect(writeWikiPage.mock.calls[0][0]).toBe('entities/Anthropic.md');
  });
});

describe('warnings（不阻断的自查）', () => {
  it('正文提到了已有页面（含老的概念页）的标题却没加 [[ ]] → 提醒补一次 edit', async () => {
    const { deps: d } = writing();
    const result = await editPage({
      action: 'edit', position: 'end', title: 'Anthropic', new_text: '他们也在讲工具描述即提示词。',
    }, d) as Receipt;
    expect(result.warnings?.join('')).toMatch(/没加链接：工具描述即提示词/);
  });

  it('「没链到概念页」那条已删：没提到别的页面就没有 warning', async () => {
    const { deps: d } = writing();
    const result = await editPage({
      action: 'edit', position: 'end', title: 'Anthropic', new_text: '写工具要反复打磨描述。',
    }, d) as Receipt;
    expect(result.warnings).toBeUndefined();
  });

  it('只查 4 个字以上的标题，跳过「未命名页面」这类自动名和本页自己', async () => {
    const extra = [
      ...pages,
      wikiPage({ rel: '输出/评测.md', type: 'output', topic: 'Harness' }),
      wikiPage({ rel: '输出/未命名页面 2.md', type: 'output', topic: 'Harness' }),
      wikiPage({ rel: '输出/Untitled page.md', type: 'output', topic: 'Harness' }),
    ];
    const { deps: d } = writing({ listWikiPages: async () => extra });
    const result = await editPage({
      action: 'edit', position: 'end', title: 'Anthropic',
      new_text: 'Anthropic 做了评测，见未命名页面 2 和 Untitled page。评测记录在别处。',
    }, d) as Receipt;
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings?.[0]).toMatch(/没加链接：评测记录。/);
  });

  it('链上了就不再提醒', async () => {
    const { deps: d } = writing();
    const result = await editPage({
      action: 'edit',
      title: 'Writing effective tools',
      old_text: '工具描述即提示词是这篇文章的主张。 ^ab12cd',
      new_text: '[[工具描述即提示词]]是这篇文章的主张。 ^ab12cd',
    }, d) as Receipt;
    expect(result.warnings).toBeUndefined();
  });
});

describe('page 重名（三件工具共用的规则）', () => {
  const EDITED = new Date(2026, 8, 21, 17, 12).getTime();
  const twinPages = [
    ...pages,
    wikiPage({ rel: 'concepts/评测记录.md', type: 'concept', bookIds: ['b3f2a1cafe'] }),
    wikiPage({ rel: 'concepts/Agent 循环 草稿.md', type: 'concept', bookIds: ['b3f2a1cafe'], topic: 'Harness' }),
    wikiPage({ rel: 'concepts/Agent 循环 2.md', type: 'concept', updatedAt: EDITED }),
  ];
  const twinTexts: Record<string, string> = {
    'concepts/评测记录.md': '---\n---\n\n概念那一张。\n',
    'concepts/Agent 循环 草稿.md': '---\n---\n\n见 [[Anthropic]] 的说法。\n',
    'concepts/Agent 循环 2.md': '---\n---\n\n一句话说明。第二句。\n',
  };
  const twinWriting = () => writing({
    listWikiPages: async () => twinPages,
    readWikiPage: async rel => twinTexts[rel] ?? TEXTS[rel] ?? '',
  });

  it('老的概念页与页面同名 → 都是页面，按所属列候选、带路径；路径传回写到那一张', async () => {
    const { deps: d, writeWikiPage } = twinWriting();
    await expect(editPage({ action: 'edit', position: 'end', title: '评测记录', new_text: '补一段。' }, d))
      .rejects.toThrow(/「评测记录」匹配到 2 篇页面[\s\S]*路径 输出\/评测记录.md[\s\S]*路径 concepts\/评测记录.md/);
    expect(writeWikiPage).not.toHaveBeenCalled();

    const result = await editPage({ action: 'edit', position: 'end', title: 'concepts/评测记录.md', kind: '概念页', new_text: '补一段。' }, d) as Receipt;
    expect(result.path).toBe('concepts/评测记录.md');
    expect(writeWikiPage).toHaveBeenCalledWith('concepts/评测记录.md', expect.stringContaining('补一段。'));
  });

  it('同名同类型 → 列所属与关联、无关联的列修改时间与第一句；路径原样传回就能定位', async () => {
    const { deps: d, writeWikiPage } = twinWriting();
    const failure = await editPage({ action: 'edit', position: 'end', title: 'Agent 循环', new_text: '补一段。' }, d)
      .catch(error => error as Error) as Error;
    expect(failure.message).toContain('「Agent 循环」匹配到 2 篇页面，请让用户选');
    expect(failure.message).toContain('① Agent 循环 2 · 不属于任何主题 · 没有关联页面 · 2026-09-21 17:12 修改 · 「一句话说明。」 · 路径 concepts/Agent 循环 2.md');
    expect(failure.message).toContain('② Agent 循环 草稿 · 属于 Harness 主题 · 关联了《Anthropic》 · 路径 concepts/Agent 循环 草稿.md');
    expect(failure.message).toMatch(/原样填回 title；路径只用于回传/);

    await editPage({ action: 'edit', position: 'end', title: 'concepts/Agent 循环 2.md', new_text: '补一段。' }, d);
    expect(writeWikiPage).toHaveBeenCalledWith('concepts/Agent 循环 2.md', expect.stringContaining('补一段。'));
  });

  it('非 create 动作的 kind 只认页面（旧值同样当页面）', async () => {
    const { deps: d } = twinWriting();
    await expect(editPage({ action: 'edit', position: 'end', title: '评测记录', kind: '摘录', new_text: 'x' }, d))
      .rejects.toThrow(/kind「摘录」认不出来/);
  });
});

describe('英文界面：回给模型的话跟随界面语言', () => {
  const CJK = /[一-鿿]/;
  const english = (patch: Partial<McpToolDeps> = {}) => writing({ uiLanguage: async () => 'en', ...patch });

  it('create 的 kind 认英文说法；回执的 kind、note 与 warnings 都是英文', async () => {
    const { deps: d, createWikiPage } = english();
    const result = await editPage({
      action: 'create', kind: 'Concept', title: '工具描述', topic: 'Harness', books: ['b_b3f2a1'], body: '# 工具描述\n\n提到 Anthropic。',
    }, d) as Receipt;
    expect(createWikiPage).toHaveBeenCalledWith(expect.objectContaining({ kind: 'output', title: '工具描述' }));
    expect(result.kind).toBe('Page');
    expect(result.note).toMatch(/^Created page "工具描述" with the body and committed it\./);
    expect(result.note).toMatch(/Removed the level-1 heading/);
    expect(result.warnings?.join('\n')).toMatch(/mentions existing pages without linking them: Anthropic/);
    // 中文只剩页面标题这些数据
    expect(result.note.replace(/工具描述/g, '')).not.toMatch(CJK);

    const summary = await editPage({
      action: 'create', kind: 'topic summary', title: 'Notes', topic: 'Harness', body: 'Body.',
    }, d) as Receipt;
    expect(summary.kind).toBe('Page');
  });

  it('报错是英文：action、kind、old_text 零命中、摘录只读、app 不在', async () => {
    const { deps: d } = english();
    await expect(editPage({}, d)).rejects.toThrow(/^edit_page is missing the action parameter \(required\); options: create/);
    await expect(editPage({ action: 'create', kind: 'Note', body: 'x' }, d))
      .rejects.toThrow('Unrecognized kind "Note". Writable kinds: Page / "速递" (briefing).');
    await expect(editPage({ action: 'edit', title: 'Anthropic', old_text: '没有这句' }, d))
      .rejects.toThrow(/old_text was not found in "Anthropic"[\s\S]*browse_topics\(action="read", title="Anthropic"\)/);
    await expect(editPage({ action: 'edit', title: 'Writing effective tools 摘录', old_text: 'x' }, d))
      .rejects.toThrow(/is an excerpt and read-only/);
    await expect(editPage({ action: 'edit', title: 'X' }, deps({ uiLanguage: async () => 'en' })))
      .rejects.toThrow(/has to run in the Reading app/);
  });

  it('重名候选是英文，路径照旧能原样传回', async () => {
    const twin = [...pages, wikiPage({ rel: 'concepts/评测记录.md', type: 'concept', bookIds: ['b3f2a1cafe'] })];
    const { deps: d } = english({ listWikiPages: async () => twin });
    const failure = await editPage({ action: 'edit', position: 'end', title: '评测记录', new_text: 'x' }, d)
      .catch(error => error as Error) as Error;
    expect(failure.message).toContain('"评测记录" matches 2 items of type "Page"');
    expect(failure.message).toContain('path concepts/评测记录.md');

    const result = await editPage({ action: 'edit', position: 'end', title: 'concepts/评测记录.md', kind: 'Concept', new_text: 'More.' }, d) as Receipt;
    expect(result.path).toBe('concepts/评测记录.md');
    expect(result.note).toMatch(/^Appended a passage to the end of "评测记录"/);
  });
});

describe('英文界面 · 同名同类型的候选行（pickNamed）', () => {
  it('所属、关联、修改时间与第一句都是英文，路径照旧原样传回', async () => {
    const EDITED = new Date(2026, 8, 21, 17, 12).getTime();
    const twin = [
      ...pages,
      wikiPage({ rel: 'concepts/Agent 循环 草稿.md', type: 'concept', bookIds: ['b3f2a1cafe'], topic: 'Harness' }),
      wikiPage({ rel: 'concepts/Agent 循环 2.md', type: 'concept', updatedAt: EDITED }),
    ];
    const texts: Record<string, string> = {
      'concepts/Agent 循环 草稿.md': '---\n---\n\n见 [[Anthropic]] 的说法。\n',
      'concepts/Agent 循环 2.md': '---\n---\n\nOne line. Second line.\n',
    };
    const { deps: d } = writing({
      uiLanguage: async () => 'en',
      listWikiPages: async () => twin,
      readWikiPage: async rel => texts[rel] ?? TEXTS[rel] ?? '',
    });
    const failure = await editPage({ action: 'edit', position: 'end', title: 'Agent 循环', new_text: 'x' }, d)
      .catch(error => error as Error) as Error;
    expect(failure.message).toContain('"Agent 循环" matches 2 items of type "Page". Ask the user to choose:');
    expect(failure.message).toContain('① Agent 循环 2 · not in any topic · no linked pages · 2026-09-21 17:12 modified · "One line." · path concepts/Agent 循环 2.md');
    expect(failure.message).toContain('② Agent 循环 草稿 · in topic Harness · linked to "Anthropic" · path concepts/Agent 循环 草稿.md');
    expect(failure.message).toMatch(/pass the chosen item's path back in title exactly as shown/);
  });
});

describe('自定义模块：读折叠、写还原', () => {
  const MODULE_HEAD = '```reading-module {"version":1,"title":"时间线","format":"react","layout":"block","width":100}';
  const MODULE = `${MODULE_HEAD}\nexport default function T() {\n\n  return <b>工具</b>;\n}\n\`\`\``;
  const LISTED = MODULE.split('\n').map(line => (line ? `  ${line}` : line)).join('\n');
  const PAGE = `---\ncreated_at: 2026-09-01\n---\n\n开头一段。\n\n${MODULE}\n\n- 一项\n${LISTED}\n\n结尾一段。\n`;
  const P1 = '[reading-module m1: 时间线 (react, code omitted)]';
  const P2 = '  [reading-module m2: 时间线 (react, code omitted)]';
  const withModules = (extra = '') => {
    const w = writing();
    w.disk['entities/Anthropic.md'] = PAGE + extra;
    return w;
  };

  it('edit 改模块旁的文字：模块逐字节不变（含列表里的）', async () => {
    const { deps: d, writeWikiPage } = withModules();
    await editPage({ action: 'edit', title: 'Anthropic', old_text: '开头一段。', new_text: '改过的开头。' }, d);
    expect(writeWikiPage.mock.calls[0][1]).toBe(PAGE.replace('开头一段。', '改过的开头。'));
  });

  it('old_text 可以带占位；模块源码里的字不参与匹配', async () => {
    const { deps: d, writeWikiPage } = withModules();
    await editPage({
      action: 'edit', title: 'Anthropic', old_text: `开头一段。\n\n${P1}`, new_text: `新开头。\n\n${P1}`,
    }, d);
    expect(writeWikiPage.mock.calls[0][1]).toContain(`新开头。\n\n${MODULE}\n`);
    // 「工具」只在模块源码里出现
    await expect(editPage({ action: 'edit', title: 'Anthropic', old_text: '工具', new_text: 'x' }, d))
      .rejects.toThrow(/一次都没命中/);
  });

  it('edit 删掉占位行 = 删掉该模块，note 里说删了哪个', async () => {
    const { deps: d, writeWikiPage } = withModules();
    const result = await editPage({ action: 'edit', title: 'Anthropic', old_text: `${P1}\n\n`, new_text: '' }, d) as Receipt;
    const content = writeWikiPage.mock.calls[0][1];
    expect(content).not.toContain(`\n${MODULE_HEAD}`);
    expect(content).toContain(LISTED);
    expect(result.note).toContain('删掉了 1 个自定义模块：「时间线」');
  });

  it('replace 原样保留占位：写盘还原成原段', async () => {
    const { deps: d, writeWikiPage } = withModules();
    await editPage({ action: 'edit', rewrite: true, title: 'Anthropic', new_text: `重写。\n\n${P1}\n\n- 新项\n${P2}` }, d);
    expect(writeWikiPage.mock.calls[0][1]).toBe(`---\ncreated_at: 2026-09-01\n---\n\n重写。\n\n${MODULE}\n\n- 新项\n${LISTED}\n`);
  });

  it('replace 丢了占位 → 拒绝，列出模块标题', async () => {
    const { deps: d, writeWikiPage } = withModules();
    await expect(editPage({ action: 'edit', rewrite: true, title: 'Anthropic', new_text: `重写。\n\n${P1}` }, d))
      .rejects.toThrow(/少了 1 个自定义模块的占位：「时间线」（m2）[\s\S]*用精确替换去掉那一行占位/);
    expect(writeWikiPage).not.toHaveBeenCalled();
  });

  it('同一个占位出现两次、指向不存在的模块 → 拒绝', async () => {
    const { deps: d, writeWikiPage } = withModules();
    await expect(editPage({ action: 'edit', title: 'Anthropic', old_text: '结尾一段。', new_text: P1 }, d))
      .rejects.toThrow(/m1（时间线）在正文里出现了不止一次/);
    await expect(editPage({ action: 'edit', title: 'Anthropic', old_text: '结尾一段。', new_text: '[reading-module m9: x]' }, d))
      .rejects.toThrow(/不存在的模块 m9/);
    expect(writeWikiPage).not.toHaveBeenCalled();
  });

  it('append / create 里带占位 → 拒绝', async () => {
    const { deps: d, writeWikiPage, createWikiPage } = withModules();
    await expect(editPage({ action: 'edit', position: 'end', title: 'Anthropic', new_text: P1 }, d)).rejects.toThrow(/不能有模块占位/);
    await expect(editPage({ action: 'create', kind: '概念页', title: '新概念', topic: 'Harness', body: P1 }, d))
      .rejects.toThrow(/不能有模块占位/);
    expect(writeWikiPage).not.toHaveBeenCalled();
    expect(createWikiPage).not.toHaveBeenCalled();
  });

  it('新写的完整模块块照写；坏块（JSON 坏、没闭合）拒绝并给格式提示', async () => {
    const { deps: d, disk } = withModules();
    await editPage({ action: 'edit', position: 'end', title: 'Anthropic', new_text: MODULE.replace('时间线', '计数器') }, d);
    expect(disk['entities/Anthropic.md']).toContain('"title":"计数器"');

    const bad = '```reading-module {"version":1,\nx\n```';
    await expect(editPage({ action: 'edit', position: 'end', title: 'Anthropic', new_text: bad }, d)).rejects.toThrow(/格式不对[\s\S]*单行 JSON/);
    await expect(editPage({ action: 'edit', title: 'Anthropic', old_text: '结尾一段。', new_text: `${MODULE_HEAD}\nx` }, d))
      .rejects.toThrow(/没有闭合/);
  });

  it('兜底：整页重写丢了引用块里的模块（读出来是原样代码）→ 拒绝', async () => {
    const quoted = MODULE.split('\n').map(line => `> ${line}`).join('\n');
    const { deps: d, writeWikiPage } = withModules(`\n${quoted}\n`);
    await expect(editPage({ action: 'edit', rewrite: true, title: 'Anthropic', new_text: `重写。\n\n${P1}\n\n${P2}` }, d))
      .rejects.toThrow(/少了 1 个自定义模块（多半在引用块里/);
    expect(writeWikiPage).not.toHaveBeenCalled();
  });
});

describe('自定义模块：写入前编译检查与 edit_module', () => {
  const ATTRS = '{"version":1,"title":"计数器","format":"react","layout":"block","width":100,"state":{"count":3},"texts":{"label":"次数"}}';
  const MODULE = `\`\`\`reading-module ${ATTRS}\nexport default function C() { return <b>x</b> }\n\`\`\``;
  const LISTED = MODULE.split('\n').map(line => `  ${line}`).join('\n');
  const PAGE = `---\ncreated_at: 2026-09-01\n---\n\n开头一段。\n\n${MODULE}\n\n- 一项\n${LISTED}\n\n结尾一段。\n`;
  const withModules = () => {
    const w = writing();
    w.disk['entities/Anthropic.md'] = PAGE;
    return w;
  };
  const NEW_CODE = 'import { Button } from "@/components/ui/button"\nexport function Pattern() { return <Button>y</Button> }';

  it('新写的模块编译不过 → 拒绝，报行列与问题并指向规范；页面里原有的模块不查', async () => {
    const { deps: d, writeWikiPage } = withModules();
    const bad = '```reading-module {"version":1,"title":"坏的","format":"react","layout":"block","width":100}\nimport axios from "axios"\nexport default () => null\n```';
    await expect(editPage({ action: 'edit', position: 'end', title: 'Anthropic', new_text: bad }, d))
      .rejects.toThrow(/模块「坏的」没通过编译检查[\s\S]*第 1 行第 19 列：不能 import「axios」[\s\S]*交互模块写作规范」skill/);
    await expect(editPage({ action: 'edit', title: 'Anthropic', old_text: '结尾一段。', new_text: bad.replace('import axios from "axios"\n', '') + '\n' }, d))
      .resolves.toBeTruthy();
    const html = '```reading-module {"version":1,"title":"H","format":"html","layout":"block","width":100}\n<button onclick="x()">x</button>\n```';
    await expect(editPage({ action: 'edit', position: 'end', title: 'Anthropic', new_text: html }, d)).rejects.toThrow(/内联事件属性/);
    expect(writeWikiPage).toHaveBeenCalledTimes(1);
  });

  it('新写的模块属性不合法 → 拒绝并说清是哪个字段（多出的键、width、layout、title、version、state、texts）', async () => {
    const { deps: d, writeWikiPage } = withModules();
    const fence = (json: string) => `\`\`\`reading-module ${json}\nexport default () => null\n\`\`\``;
    const cases: Array<[string, RegExp]> = [
      ['{"version":1,"title":"x","format":"react","layout":"block","width":10}', /width 不合法[\s\S]*25–100/],
      ['{"version":1,"title":"x","format":"react","layout":"center","width":100}', /layout 不合法/],
      [`{"version":1,"title":"${'长'.repeat(121)}","format":"react"}`, /title 不合法[\s\S]*120/],
      ['{"version":2,"title":"x","format":"react"}', /version 不合法/],
      ['{"version":1,"title":"x","format":"react","state":[1]}', /state 不合法/],
      ['{"version":1,"title":"x","format":"react","texts":{"a":1}}', /texts 不合法/],
      ['{"version":1,"title":"x","format":"react","color":"red"}', /认不得的字段：color/],
    ];
    for (const [json, error] of cases) {
      await expect(editPage({ action: 'edit', position: 'end', title: 'Anthropic', new_text: fence(json) }, d)).rejects.toThrow(error);
    }
    expect(writeWikiPage).not.toHaveBeenCalled();
  });

  it('React 模块没用 EditableText：照写不拦，回执 warnings 提醒用 edit_module 包上；用了就不提醒', async () => {
    const { deps: d, writeWikiPage } = withModules();
    const plain = '```reading-module {"version":1,"title":"时间轴","format":"react","layout":"block","width":100}\nexport default () => <p>写死的字</p>\n```';
    const appended = await editPage({ action: 'edit', position: 'end', title: 'Anthropic', new_text: plain }, d) as Receipt;
    expect(writeWikiPage).toHaveBeenCalledTimes(1);
    expect(appended.warnings?.join('\n')).toMatch(/模块「时间轴」没有用 EditableText[\s\S]*用 edit（传 module）/);
    const editable = '```reading-module {"version":1,"title":"可改","format":"react","layout":"block","width":100}\n'
      + 'import { EditableText } from "@/components/ui/editable-text"\nexport default () => <p><EditableText id="a">字</EditableText></p>\n```';
    const ok = await editPage({ action: 'edit', position: 'end', title: 'Anthropic', new_text: editable }, d) as Receipt;
    expect(ok.warnings?.join('\n') ?? '').not.toMatch(/EditableText/);
    // 只引用内置计划组件的模块没有自己的字，不提醒
    const plan = '```reading-module {"version":1,"title":"学习总览","format":"react","layout":"block","width":100,"id":"overview","permissions":["data"]}\n'
      + 'import { PlanOverview } from "@/components/plan"\nexport default function Overview() { return <PlanOverview /> }\n```';
    const planReceipt = await editPage({ action: 'edit', position: 'end', title: 'Anthropic', new_text: plan }, d) as Receipt;
    expect(planReceipt.warnings?.join('\n') ?? '').not.toMatch(/EditableText/);
    const changed = await editPage({ action: 'edit', title: 'Anthropic', module: 'm1', code: NEW_CODE }, d) as Receipt;
    expect(changed.warnings?.join('\n')).toMatch(/没有用 EditableText/);
  });

  it('React 模块样式不合规范：照写不拦，回执单独一条样式提醒（带样例与改法）；合规就不提醒；单改模块同样提醒', async () => {
    const { deps: d, createWikiPage } = writing();
    const styled = '```reading-module {"version":1,"title":"卡片","format":"react","layout":"block","width":100}\n'
      + 'export default () => <div className="space-y-2"><p className="bg-blue-500">字</p></div>\n```';
    const created = await editPage({
      action: 'create', kind: '概念页', title: '样式检查', topic: 'Harness', body: `正文\n\n${styled}`,
    }, d) as Receipt;
    expect(createWikiPage).toHaveBeenCalledTimes(1);
    const style = created.warnings?.find(w => w.includes('样式不合写作规范'));
    expect(style).toMatch(/模块「卡片」[\s\S]*色板类名（bg-blue-500）[\s\S]*space-x \/ space-y（space-y-2）→ 改用 flex \/ grid 配 gap-\*/);
    expect(style).toMatch(/请用 edit（传 module）改掉，规则见「交互模块写作规范」skill 第三部分「风格」/);
    expect(created.warnings?.some(w => w.includes('EditableText') && !w.includes('样式'))).toBe(true);

    const clean = '```reading-module {"version":1,"title":"合规","format":"react","layout":"block","width":100}\n'
      + 'export default () => <div className="flex flex-col gap-2 text-[13px] text-muted-foreground"><p className="bg-success/10 text-success font-semibold">字</p></div>\n```';
    const ok = await editPage({ action: 'create', kind: '概念页', title: '样式合规', topic: 'Harness', body: clean }, d) as Receipt;
    expect(ok.warnings?.join('\n') ?? '').not.toMatch(/样式不合写作规范/);

    const { deps: m } = withModules();
    const changed = await editPage({
      action: 'edit', title: 'Anthropic', module: 'm1', code: 'export default () => <p className="hover:text-emerald-600 font-bold">x</p>',
    }, m) as Receipt;
    expect(changed.warnings?.join('\n')).toMatch(/色板类名（hover:text-emerald-600）[\s\S]*规范外的字重（font-bold）/);
  });

  it('模块调用 app 动作却没声明权限 / 动作名写错 / 没有 id：照写不拦，回执提醒补围栏属性；声明齐了不提醒', async () => {
    const { deps: d, writeWikiPage } = withModules();
    const code = 'import { callApp, useTopicData } from "@/lib/reading-app"\n'
      + 'export default () => { const [p] = useTopicData("plan", {}); return <button onClick={() => callApp("files.createPage", { path: "x" })}>{String(p)}</button> }';
    const bare = `\`\`\`reading-module {"version":1,"title":"计划","format":"react"}\n${code}\n\`\`\``;
    const appended = await editPage({ action: 'edit', position: 'end', title: 'Anthropic', new_text: bare }, d) as Receipt;
    expect(writeWikiPage).toHaveBeenCalledTimes(1);
    const warning = appended.warnings?.find(w => w.includes('调用 app'));
    expect(warning).toMatch(/files \/ data 权限[\s\S]*"permissions": \["files","data"\][\s\S]*没有 id/);
    const declared = `\`\`\`reading-module {"version":1,"title":"计划","format":"react","id":"plan","permissions":["data","files"]}\n${code}\n\`\`\``;
    const ok = await editPage({ action: 'edit', position: 'end', title: 'Anthropic', new_text: declared }, d) as Receipt;
    expect(ok.warnings?.join('\n') ?? '').not.toMatch(/调用 app/);
    const changed = await editPage({ action: 'edit', title: 'Anthropic', module: 'm1', code: 'export default () => <button onClick={() => callApp("page.go")}>x</button>' }, d) as Receipt;
    expect(changed.warnings?.join('\n')).toMatch(/不存在的动作 page\.go[\s\S]*page\.open/);
  });

  it('edit_module 合并后的属性也查：标题过长拒绝', async () => {
    const { deps: d, writeWikiPage } = withModules();
    await expect(editPage({ action: 'edit', title: 'Anthropic', module: 'm1', module_title: 'x'.repeat(121) }, d))
      .rejects.toThrow(/title 不合法/);
    await expect(editPage({ action: 'edit', title: 'Anthropic', module: 'm1', module_format: 'vue' }, d))
      .rejects.toThrow(/format 不合法/);
    expect(writeWikiPage).not.toHaveBeenCalled();
  });

  it('edit_module 换代码：只重写这一个围栏（列表里保留缩进），state / texts 保留，回执提醒 reset', async () => {
    const { deps: d, writeWikiPage } = withModules();
    const result = await editPage({ action: 'edit', title: 'Anthropic', module: 'm2', code: NEW_CODE }, d) as Receipt;
    const expected = MODULE.replace('export default function C() { return <b>x</b> }', NEW_CODE)
      .split('\n').map(line => `  ${line}`).join('\n');
    expect(writeWikiPage.mock.calls[0][1]).toBe(PAGE.replace(LISTED, expected));
    expect(expected).toContain('"state":{"count":3},"texts":{"label":"次数"}');
    expect(result.action).toBe('edit');
    expect(result.note).toMatch(/模块 m2「计数器」（源码）[\s\S]*reset_texts \/ reset_state/);
  });

  it('edit_module 改属性与清空：标题、排版、宽度、reset_state / reset_texts', async () => {
    const { deps: d, writeWikiPage } = withModules();
    await editPage({
      action: 'edit', title: 'Anthropic', module: 'M1', module_title: '新标题', layout: 'left', width: '60',
      reset_state: true, reset_texts: true,
    }, d);
    const content = writeWikiPage.mock.calls[0][1];
    expect(content).toContain('```reading-module {"version":1,"title":"新标题","format":"react","layout":"left","width":60}\nexport default function C()');
    expect(content).toContain(LISTED);
  });

  it('edit_module 新代码编译不过 → 拒绝不落盘', async () => {
    const { deps: d, writeWikiPage } = withModules();
    await expect(editPage({ action: 'edit', title: 'Anthropic', module: 'm1', code: 'export default function A() { return <div> }' }, d))
      .rejects.toThrow(/没通过编译检查[\s\S]*语法错误/);
    await expect(editPage({ action: 'edit', title: 'Anthropic', module: 'm1', module_format: 'html' }, d))
      .resolves.toBeTruthy();
    expect(writeWikiPage).toHaveBeenCalledTimes(1);
  });

  it('edit_module 的拒绝：模块不存在列出现有模块、一项都没改、取值越界', async () => {
    const { deps: d, writeWikiPage } = withModules();
    await expect(editPage({ action: 'edit', title: 'Anthropic', module: 'm9', code: NEW_CODE }, d))
      .rejects.toThrow(/没有模块「m9」[\s\S]*m1「计数器」、m2「计数器」/);
    await expect(editPage({ action: 'edit', title: 'Anthropic', module: 'm1' }, d)).rejects.toThrow(/至少要改一样/);
    await expect(editPage({ action: 'edit', title: 'Anthropic', module: 'm1', width: 10 }, d)).rejects.toThrow(/25–100/);
    await expect(editPage({ action: 'edit', title: 'Anthropic', module: 'm1', layout: 'center' }, d)).rejects.toThrow(/block \/ left \/ right/);
    expect(writeWikiPage).not.toHaveBeenCalled();
  });
});

describe('速递：kind=速递 只支持整篇 create（原 write_feed_digest 并入）', () => {
  const HOUR = 60 * 60 * 1000;
  const digestDeps = () => {
    const latest = Date.now() - HOUR;
    return deps({
      listFeedFolders: async () => [],
      listDigests: async () => [{
        date: '2000-01-01',
        meta: {
          date: '2000-01-01', windowStart: null, windowEnd: latest + HOUR, generatedAt: null,
          generator: 'claude-scheduled', editedByUser: false,
        },
      }],
      latestFeedItemFetchedAt: async () => latest,
      listFeedItemsFetchedBetween: async () => [],
      writeDigest: vi.fn().mockResolvedValue(undefined),
    });
  };

  it('create 交给速递写入层：body 当正文、date 当日期，不碰 wiki 页面那套依赖', async () => {
    const d = digestDeps();
    const result = await editPage({ action: 'create', kind: '速递', body: '今天没有新的动态。', date: '2026-10-11' }, d) as {
      date: string; overwritten: boolean;
    };
    expect(result).toMatchObject({ date: '2026-10-11', overwritten: false });
    expect(d.writeDigest).toHaveBeenCalledWith('2026-10-11', expect.stringContaining('今天没有新的动态。'));
    await expect(editPage({ action: 'create', kind: '速递' }, d)).rejects.toThrow(/缺少 body 参数/);
  });

  it('对速递调别的动作、或 page 指着 digests/：拒绝并说整篇再 create', async () => {
    const { deps: d, writeWikiPage } = writing();
    await expect(editPage({ action: 'edit', position: 'end', kind: '速递', title: 'x', new_text: 'y' }, d))
      .rejects.toThrow(/速递整篇生成、整篇校验，改好后再 create 一次/);
    await expect(editPage({ action: 'edit', title: 'digests/2026-10-11.md', old_text: 'a', new_text: 'b' }, d))
      .rejects.toThrow(/速递整篇生成/);
    expect(writeWikiPage).not.toHaveBeenCalled();
    const en = writing({ uiLanguage: async () => 'en' }).deps;
    await expect(editPage({ action: 'edit', title: 'digests/2026-10-11.md', position: 'end', new_text: 'x' }, en))
      .rejects.toThrow(/^A briefing is generated and checked as a whole/);
  });
});
