/**
 * 真建一个 Pi 会话（不发模型请求）：看提示词、上下文文件、工具清单与读文件的第二道关是不是我们要的样子。
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { McpToolDeps } from '@reading/core/tools';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { bindingInEntries, createWenjiAgent, RESULT_BINDING_ENTRY, type WenjiAgent } from '../agent.js';

const base = mkdtempSync(join(tmpdir(), 'wenji-agent-'));
const dataDir = join(base, 'data');
const parent = join(base, 'parent');
const wiki = join(parent, 'wiki');
const skills = join(base, 'skills');
mkdirSync(join(wiki, 'topics'), { recursive: true });
mkdirSync(join(skills, 'demo-skill'), { recursive: true });
mkdirSync(dataDir, { recursive: true });
writeFileSync(join(parent, 'CLAUDE.md'), 'PARENT-RULES-SHOULD-NOT-LOAD');
writeFileSync(join(wiki, 'CLAUDE.md'), '# Wiki 维护规范\n\nWIKI-SCHEMA-NOT-LOADED\n\n## 记住的事\n\n- WIKI-RULES-LOADED\n\n## 别的节\n\nAFTER-SECTION-NOT-LOADED\n');
writeFileSync(join(wiki, 'topics', 'a.md'), '# A\n\nhello wiki');
writeFileSync(join(base, 'secret.txt'), 'secret');
writeFileSync(join(skills, 'demo-skill', 'SKILL.md'), '---\nname: demo-skill\ndescription: 演示用的 skill\n---\n\n正文');

const ports = {
  deps: { uiLanguage: async () => 'zh' } as unknown as McpToolDeps,
  isAppRunning: async () => false,
  callApp: async () => {
    throw new Error('app 没开');
  },
};

let agent: WenjiAgent;

beforeAll(async () => {
  agent = await createWenjiAgent({
    dataDir,
    wikiRoot: wiki,
    apiKey: 'test-key',
    session: 'memory',
    ports,
    skillsDir: skills,
  });
});

afterAll(() => {
  agent?.dispose();
  rmSync(base, { recursive: true, force: true });
});

function tool(name: string) {
  const found = agent.session.agent.state.tools.find(t => t.name === name);
  if (!found) throw new Error(`没有工具 ${name}`);
  return found;
}

describe('createWenjiAgent', () => {
  it('Pi 的配置目录落在 app 数据目录下', () => {
    expect(process.env.PI_CODING_AGENT_DIR).toBe(join(dataDir, 'agent', 'pi'));
    expect(process.env.PI_OFFLINE).toBe('1');
  });

  it('默认模型是 V4.1 Flash', () => {
    expect(agent.model).toBe('deepseek-flash');
    expect(agent.session.model?.id).toBe('deepseek-flash');
  });

  it('工具：文件和通用（没开 bash 时没有它，本机没 rg 时没有 grep）+ 深读五件 + fetch_url + web_search；老的六件都去掉了', () => {
    for (const name of ['read', 'ls', 'find', 'write', 'edit', 'ask_user', 'check_feeds', 'manage_feeds', 'transcribe_media', 'import_file', 'check_maps', 'fetch_url', 'web_search']) {
      expect(agent.tools).toContain(name);
    }
    for (const name of ['bash', 'powershell', 'edit_page', 'browse_topics', 'manage_files', 'manage_topics', 'save_component', 'get_app_context']) {
      expect(agent.tools).not.toContain(name);
    }
    expect(agent.session.agent.state.tools.map(t => t.name).sort()).toEqual([...agent.tools].sort());
  });

  it('系统提示词：深读的开头段 + 只有 wiki 根目录的 CLAUDE.md + skill 清单，没有 Pi 自己的文档段', () => {
    const prompt = agent.session.systemPrompt;
    expect(prompt).toContain('你是「深读」app 里的助手');
    expect(prompt).toContain('WIKI-RULES-LOADED');
    // CLAUDE.md 只带「记住的事」那一节
    expect(prompt).not.toContain('WIKI-SCHEMA-NOT-LOADED');
    expect(prompt).not.toContain('AFTER-SECTION-NOT-LOADED');
    expect(prompt).not.toContain('PARENT-RULES-SHOULD-NOT-LOAD');
    expect(prompt).toContain('demo-skill');
    expect(prompt).not.toContain('Pi documentation');
    expect(prompt).not.toContain('expert coding assistant');
  });

  it('read 的第二道关：工具底层也只读 wiki 和 skill 目录', async () => {
    const read = tool('read');
    const ok = await read.execute('t1', { path: 'topics/a.md' });
    expect(JSON.stringify(ok.content)).toContain('hello wiki');
    const skill = await read.execute('t2', { path: join(skills, 'demo-skill', 'SKILL.md') });
    expect(JSON.stringify(skill.content)).toContain('演示用的 skill');
    await expect(read.execute('t3', { path: join(base, 'secret.txt') })).rejects.toThrow(/只能读 wiki 目录/);
  });

  it('find 不依赖 fd：用 Node 的 glob', async () => {
    const res = await tool('find').execute('t4', { pattern: '**/*.md' });
    expect(JSON.stringify(res.content)).toContain('topics/a.md');
  });

  it('import_file 换成 manage_files import 交给 app，app 没开如实报错', async () => {
    await expect(tool('import_file').execute('t5', { items: ['https://a.test'], to: 'topics' }))
      .rejects.toThrow(/app 没开/);
  });
});

describe('结果去处：绑定了才有 submit_result', () => {
  const binding = { topic: 'AI', data: 'progress-p1', key: 'grade-u1', kind: 'grade' as const };

  it('平时的会话没有 submit_result', () => {
    expect(agent.binding).toBeNull();
    expect(agent.tools).not.toContain('submit_result');
  });

  it('带绑定：有 submit_result，参数不对报错、不交；对了交回整理过的结果；绑定记进会话', async () => {
    const got: unknown[] = [];
    const bound = await createWenjiAgent({
      dataDir,
      wikiRoot: wiki,
      apiKey: 'test-key',
      session: 'memory',
      ports,
      skillsDir: skills,
      result: { binding, submit: (value, b) => got.push({ value, b }) },
    });
    try {
      expect(bound.binding).toEqual(binding);
      expect(bound.tools).toContain('submit_result');
      const submit = bound.session.agent.state.tools.find(t => t.name === 'submit_result')!;
      await expect(submit.execute('s1', { verdict: 'ok', summary: '', comments: [] })).rejects.toThrow(/verdict[\s\S]*summary/);
      expect(got).toEqual([]);
      const res = await submit.execute('s2', { verdict: 'pass', summary: ' 都对了 ', comments: [{ ref: 'q1', text: '好', extra: 1 }] });
      expect(JSON.stringify(res.content)).toContain('已记录');
      expect(got).toEqual([{ value: { verdict: 'pass', summary: '都对了', comments: [{ ref: 'q1', text: '好' }] }, b: binding }]);
      expect(bindingInEntries(bound.session.sessionManager.getEntries())).toEqual(binding);
    } finally {
      bound.dispose();
    }
  });

  it('只给 submit、会话里也没记绑定：不加 submit_result', async () => {
    const plain = await createWenjiAgent({
      dataDir, wikiRoot: wiki, apiKey: 'test-key', session: 'memory', ports, skillsDir: skills,
      result: { submit: () => {} },
    });
    try {
      expect(plain.binding).toBeNull();
      expect(plain.tools).not.toContain('submit_result');
    } finally {
      plain.dispose();
    }
  });

  it('bindingInEntries 取最后一条合法的绑定记录', () => {
    const later = { ...binding, key: 'grade-u2' };
    expect(bindingInEntries([
      { type: 'custom', customType: RESULT_BINDING_ENTRY, data: binding },
      { type: 'custom', customType: 'other', data: later },
      { type: 'custom', customType: RESULT_BINDING_ENTRY, data: { ...later, kind: 'nope' } },
    ])).toEqual(binding);
    expect(bindingInEntries([{ type: 'custom', customType: RESULT_BINDING_ENTRY, data: later }])).toEqual(later);
    expect(bindingInEntries([])).toBeNull();
  });
});
