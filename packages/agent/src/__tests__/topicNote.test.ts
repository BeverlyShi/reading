import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { bashTopicNote, similarTopics, topicFolders, topicWriteNote } from '../tools/topicNote.js';

describe('similarTopics：新主题名和已有主题比', () => {
  it('去掉空白标点、不分大小写相同的算相近；互相包含（至少两个字）也算', () => {
    const existing = ['AI科技观察', 'Agent 学习', '投资', '美'];
    expect(similarTopics('AI 科技观察', existing)).toEqual(['AI科技观察']);
    expect(similarTopics('agent学习', existing)).toEqual(['Agent 学习']);
    expect(similarTopics('AI科技观察速递', existing)).toEqual(['AI科技观察']);
    expect(similarTopics('美债', existing)).toEqual([]);
    expect(similarTopics('订阅速递存档', existing)).toEqual([]);
  });
});

describe('topicFolders：wiki 根下的主题文件夹', () => {
  it('不算隐藏目录、待整理、digests、assets 和文件', () => {
    const root = mkdtempSync(join(tmpdir(), 'wenji-topics-'));
    for (const dir of ['学习', '.reading', '待整理', 'digests', 'assets', '测试']) mkdirSync(join(root, dir));
    writeFileSync(join(root, '主题介绍.md'), '# 主题介绍');
    expect(topicFolders(root).sort()).toEqual(['学习', '测试'].sort());
  });
});

describe('topicWriteNote：write 写完的主题提示', () => {
  const base = { existed: false, topicExisted: false, topicsBefore: ['AI科技观察', '学习'], tool: 'write' };

  it('新建主题、有相近的：点名相近的主题，让模型决定挪不挪', () => {
    const note = topicWriteNote({ ...base, rel: 'AI 科技观察/2026-11-09 速递.md' });
    expect(note).toMatch(/新建了主题「AI 科技观察」/);
    expect(note).toMatch(/相近的主题：「AI科技观察」/);
  });

  it('新建主题、没有相近的：说明主题页和那一行由 app 补，下一步去补简介', () => {
    const note = topicWriteNote({ ...base, rel: '订阅速递存档/2026-11-09 速递.md' });
    expect(note).toMatch(/新建了主题「订阅速递存档」，没有名字相近/);
    expect(note).toMatch(/在冒号后补上简介/);
  });

  it('写进已有主题、写根目录文件、写待整理：不提主题', () => {
    expect(topicWriteNote({ ...base, rel: '学习/新页.md', topicExisted: true })).toBe('');
    expect(topicWriteNote({ ...base, rel: '主题介绍.md', topicExisted: true })).toBe('');
    expect(topicWriteNote({ ...base, rel: '待整理/新页.md' })).toBe('');
  });

  it('write 覆盖了原来就有的文件：提醒；edit 不提醒', () => {
    expect(topicWriteNote({ ...base, rel: '学习/旧页.md', topicExisted: true, existed: true })).toMatch(/整篇覆盖/);
    expect(topicWriteNote({ ...base, rel: '学习/旧页.md', topicExisted: true, existed: true, tool: 'edit' })).toBe('');
  });

  it('英文', () => {
    expect(topicWriteNote({ ...base, rel: 'Notes/a.md' }, 'en')).toMatch(/created a new Topic "Notes"/);
  });
});

describe('bashTopicNote：命令前后主题文件夹的变化', () => {
  it('没变化不说话', () => {
    expect(bashTopicNote(['甲', '乙'], ['乙', '甲'])).toBe('');
  });

  it('删了：说主题介绍那一行 app 自动去掉，不用改也不用回头查', () => {
    const note = bashTopicNote(['甲', '乙', '丙'], ['乙']);
    expect(note).toContain('删掉了主题「甲」、「丙」');
    expect(note).toMatch(/app 会在后台自动去掉，不用改，也不用回头查/);
  });

  it('少一个多一个当成改名', () => {
    expect(bashTopicNote(['旧名', '乙'], ['新名', '乙'])).toMatch(/^主题「旧名」改名成了「新名」：.*\[\[旧名\]\]/);
  });

  it('新建：说 app 自动补主题页和那一行；名字和已有主题相近就点出来', () => {
    const note = bashTopicNote(['AI科技观察'], ['AI科技观察', 'AI 科技观察', '健康']);
    expect(note).toContain('新建了主题「AI 科技观察」、「健康」');
    expect(note).toContain('已有和「AI 科技观察」名字相近的主题：「AI科技观察」');
    expect(note).not.toContain('已有和「健康」');
  });

  it('英文', () => {
    expect(bashTopicNote(['a', 'b'], ['b'], 'en')).toMatch(/^Deleted Topic "a"/);
  });
});
