import { describe, expect, it } from 'vitest';

import { AGENT_QUOTE_MAX, formatAttachmentBlock, formatContextBlock, formatQuoteBlock, makeQuote, splitContextBlock, splitSkillBlock, type AgentAttachment } from '@reading/core/agent';

import { historyOf } from '../host.js';

describe('historyOf：老会话回放给界面', () => {
  it('用户、回复、工具（失败带原因）、页面卡片、整理分隔线；跳过附加的位置行和删除', () => {
    const messages = [
      { role: 'custom', customType: 'wenji_user_context', content: '[位置]' },
      { role: 'user', content: [{ type: 'text', text: '帮我写一页' }] },
      {
        role: 'assistant',
        content: [
          { type: 'thinking', thinking: '先看主题' },
          { type: 'text', text: '好的' },
          { type: 'toolCall', id: 't1', name: 'edit_page', arguments: { title: 'A' } },
          { type: 'toolCall', id: 't2', name: 'read', arguments: { path: 'x.md' } },
        ],
      },
      {
        role: 'toolResult', toolCallId: 't1', isError: false, content: [],
        details: { pageChanges: [{ action: 'create', path: 'a.md', title: 'A' }, { action: 'delete', path: 'b.md', title: 'B' }] },
      },
      { role: 'toolResult', toolCallId: 't2', isError: true, content: [{ type: 'text', text: '没有这个文件' }] },
      { role: 'compactionSummary', summary: '…' },
    ];
    expect(historyOf(messages as never)).toEqual([
      { kind: 'user', text: '帮我写一页' },
      { kind: 'assistant', text: '好的', thinking: '先看主题' },
      { kind: 'tool', id: 't1', tool: 'edit_page', args: { title: 'A' }, ok: true },
      { kind: 'tool', id: 't2', tool: 'read', args: { path: 'x.md' }, ok: false, error: '没有这个文件' },
      { kind: 'page', change: { action: 'create', path: 'a.md', title: 'A' } },
      { kind: 'compaction' },
    ]);
  });

  it('带附件的一句：图片还原成 data 地址，文件从末尾说明段拆出来，正文不带说明段', () => {
    const atts: AgentAttachment[] = [
      { id: '11111111-1111-4111-8111-111111111111', kind: 'image', name: '截图.png', size: 10, path: '/a/1/截图.png', mime: 'image/png' },
      { id: '22222222-2222-4222-8222-222222222222', kind: 'pdf', name: '综述.pdf', size: 20, path: '/a/2/综述.pdf', textPath: '/a/2/综述.pdf.txt' },
    ];
    const messages = [
      // 带图时 Pi 会在后面再追加一行图片说明
      { role: 'user', content: [{ type: 'text', text: `看看这两个${formatAttachmentBlock(atts)}\n\n[Image resized from 3000x2000]` }, { type: 'image', data: 'QUJD', mimeType: 'image/png' }] },
      { role: 'user', content: [{ type: 'text', text: formatAttachmentBlock([atts[1]]).trimStart() }] },
    ];
    expect(historyOf(messages as never)).toEqual([
      { kind: 'user', text: '看看这两个', images: ['data:image/png;base64,QUJD'], files: [{ id: atts[1].id, kind: 'pdf', name: '综述.pdf', size: 20, path: '/a/2/综述.pdf', textPath: '/a/2/综述.pdf.txt' }] },
      { kind: 'user', text: '', files: [{ id: atts[1].id, kind: 'pdf', name: '综述.pdf', size: 20, path: '/a/2/综述.pdf', textPath: '/a/2/综述.pdf.txt' }] },
    ]);
  });

  it('带引用（AI 伴读）的一句：引用段拆出来成 quote，和附件段一起时也拆得开', () => {
    const quote = makeQuote('  生成式分子设计最大的问题不是能不能生成。 ', { kind: 'page', title: '研究笔记', path: 'questions/AI 生物医药/研究笔记.md' })!;
    const pdf: AgentAttachment = { id: '33333333-3333-4333-8333-333333333333', kind: 'text', name: 'a.md', size: 1, path: '/a/3/a.md' };
    const messages = [
      { role: 'user', content: [{ type: 'text', text: `解释一下${formatQuoteBlock(quote)}` }] },
      { role: 'user', content: [{ type: 'text', text: `对照这个${formatQuoteBlock(quote)}${formatAttachmentBlock([pdf])}` }] },
    ];
    expect(historyOf(messages as never)).toEqual([
      { kind: 'user', text: '解释一下', quote },
      { kind: 'user', text: '对照这个', files: [pdf], quote },
    ]);
    expect(quote.text).toBe('生成式分子设计最大的问题不是能不能生成。');
  });

  it('模块附带的数据：拆出来只留说明行；技能段、引用段、附件段一起时也拆得开', () => {
    const context = { label: '第 2 单元的题目和回答', data: { answers: { q1: '有 <context> 字样也不怕' } } };
    const skill = '<skill name="unit-assessment" location="/s/SKILL.md">\n正文\n</skill>\n\n';
    const pdf: AgentAttachment = { id: '44444444-4444-4444-8444-444444444444', kind: 'text', name: 'b.md', size: 1, path: '/a/4/b.md' };
    const quote = makeQuote('一段', { kind: 'page', title: 'p', path: 'p.md' })!;
    const messages = [
      { role: 'user', content: [{ type: 'text', text: `${skill}批改第 2 单元${formatContextBlock(context)}` }] },
      { role: 'user', content: [{ type: 'text', text: `看看${formatQuoteBlock(quote)}${formatContextBlock(context, 'en')}${formatAttachmentBlock([pdf])}` }] },
    ];
    expect(historyOf(messages as never)).toEqual([
      { kind: 'user', text: '批改第 2 单元', skill: 'unit-assessment', context: { label: context.label } },
      { kind: 'user', text: '看看', files: [pdf], quote, context: { label: context.label } },
    ]);
    expect(formatContextBlock(context)).toContain('"data":{"answers"');
    expect(splitContextBlock('没有附带')).toEqual({ text: '没有附带' });
    expect(formatContextBlock(null)).toBe('');
  });

  it('引用的出处指向内置助手真有的工具（read / edit / check_feeds），不提 browse_topics、edit_page', () => {
    const page = formatQuoteBlock(makeQuote('一段', { kind: 'page', title: '甲', path: 'T/甲.md' }));
    expect(page).toContain('用 read 读、用 edit 改');
    const book = formatQuoteBlock(makeQuote('一段', { kind: 'book', title: 'SICP', short_id: 'ab', path: '书/SICP.pdf' }));
    expect(book).toContain('wiki 里的原文文件，用 read 读');
    expect(book).toContain('"path":"书/SICP.pdf"');
    expect(formatQuoteBlock(makeQuote('一段', { kind: 'book', title: 'SICP', short_id: 'ab' }))).toContain('以选中的这段为准');
    for (const block of [page, book]) expect(block).not.toMatch(/browse_topics|edit_page/);
  });

  it('引用最多带 AGENT_QUOTE_MAX 字，超出标 truncated；空的不成引用', () => {
    const long = makeQuote('字'.repeat(AGENT_QUOTE_MAX + 5), { kind: 'feed_item', title: 'x', short_id: 'abcd1234' })!;
    expect(Array.from(long.text)).toHaveLength(AGENT_QUOTE_MAX);
    expect(long.truncated).toBe(true);
    expect(formatQuoteBlock(long)).toContain('只带了前面一部分');
    expect(makeQuote('  \n ', { kind: 'feed_item', title: 'x', short_id: 'abcd1234' })).toBeNull();
  });
});

/** 照 Pi 的 _expandSkillCommand：/skill:<名字> 后面的话 trim 后接在技能段后面 */
function expandSkill(wire: string): string {
  const space = wire.indexOf(' ');
  const name = space === -1 ? wire.slice(7) : wire.slice(7, space);
  const args = space === -1 ? '' : wire.slice(space + 1).trim();
  const block = `<skill name="${name}" location="/x/.pi/skills/${name}/SKILL.md">\nReferences are relative to /x/.pi/skills/${name}.\n\n# 学习计划\n\n先问三件事。\n</skill>`;
  return args ? `${block}\n\n${args}` : block;
}

describe('点名技能的一句', () => {
  it('splitSkillBlock：拆出技能名和用户的话；不是技能段原样返回', () => {
    expect(splitSkillBlock(expandSkill('/skill:learning-plan 学 Rust\n每周 5 小时'))).toEqual({ skill: 'learning-plan', text: '学 Rust\n每周 5 小时' });
    expect(splitSkillBlock(expandSkill('/skill:learning-plan '))).toEqual({ skill: 'learning-plan', text: '' });
    expect(splitSkillBlock('你好 <skill name="a" location="b">')).toEqual({ skill: null, text: '你好 <skill name="a" location="b">' });
  });

  it('historyOf：回放只留技能 id + 用户的话，技能全文不显示；带引用、附件时也拆得开', () => {
    const quote = makeQuote('Rust 所有权', { kind: 'page', title: '笔记', path: 'a.md' })!;
    const file: AgentAttachment = { id: '44444444-4444-4444-8444-444444444444', kind: 'text', name: '路线.md', size: 1, path: '/a/4/路线.md' };
    const messages = [
      { role: 'user', content: [{ type: 'text', text: expandSkill('/skill:learning-plan 学 Rust') }] },
      { role: 'user', content: [{ type: 'text', text: expandSkill(`/skill:learning-plan 照这个排${formatQuoteBlock(quote)}${formatAttachmentBlock([file])}`) }] },
      { role: 'user', content: [{ type: 'text', text: expandSkill(`/skill:learning-plan ${formatQuoteBlock(quote)}`) }] },
      { role: 'user', content: [{ type: 'text', text: expandSkill('/skill:learning-plan ') }] },
    ];
    expect(historyOf(messages as never)).toEqual([
      { kind: 'user', text: '学 Rust', skill: 'learning-plan' },
      { kind: 'user', text: '照这个排', skill: 'learning-plan', files: [file], quote },
      { kind: 'user', text: '', skill: 'learning-plan', quote },
      { kind: 'user', text: '', skill: 'learning-plan' },
    ]);
  });
});

describe('loadTaskSkill：后台任务点名的技能', () => {
  it('只认白名单里的技能，读 SKILL.md 去掉 frontmatter；文件没有或是空的为 null', async () => {
    const { mkdtemp, mkdir, writeFile } = await import('node:fs/promises');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const { loadTaskSkill } = await import('../host.js');
    const dir = await mkdtemp(join(tmpdir(), 'skills-'));
    await mkdir(join(dir, 'unit-assessment'));
    await writeFile(join(dir, 'unit-assessment', 'SKILL.md'), '---\nname: unit-assessment\ndescription: x\n---\n\n# 单元测评\n\n出题带出处\n');
    await mkdir(join(dir, 'learning-plan'));
    await writeFile(join(dir, 'learning-plan', 'SKILL.md'), '# 学习计划\n');
    expect(await loadTaskSkill('unit-assessment', dir)).toEqual({ name: 'unit-assessment', body: '# 单元测评\n\n出题带出处', dir: join(dir, 'unit-assessment') });
    expect(await loadTaskSkill('learning-plan', dir)).toBeNull();
    expect(await loadTaskSkill('unit-assessment', join(dir, 'nope'))).toBeNull();
  });
});
