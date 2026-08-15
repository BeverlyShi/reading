/**
 * promptOverride.test.ts — 生效预设与「最近一次真实运行 prompt」的存取（dev-only 通道）
 *
 * 这条通道的失效方式只有两种：存进去读不回来（评测白调）、坏数据把运行搞崩（用户问不了
 * 问题）。两种都在这里钉住；「真实链路会不会用上它」由 agentDriver.test 与 systemRules 覆盖。
 */
import { beforeEach, describe, expect, it } from 'vitest';

import {
  activePromptRunOptions,
  clearActivePromptOverride,
  getActivePromptOverride,
  getLastRealRunPrompt,
  recordLastRealRunPrompt,
  setActivePromptOverride,
} from '../promptOverride';

const ACTIVE_KEY = 'agentLab.activePromptOverride';
const LAST_RUN_KEY = 'agentLab.lastRealRunPrompt';

beforeEach(() => {
  localStorage.clear();
});

describe('生效预设存取', () => {
  it('没有生效预设时读出 null，运行参数为空对象（走生产默认）', () => {
    expect(getActivePromptOverride()).toBeNull();
    expect(activePromptRunOptions()).toEqual({});
  });

  it('设为生效后往返一致，activatedAt 由模块打戳', () => {
    const before = Date.now();
    setActivePromptOverride({
      presetName: '提炼实验 A',
      template: '模板 {{outlineWorkflow}}',
      outlineSection: '纪律段 A',
      baseTemplateHash: 'abc123',
    });
    const active = getActivePromptOverride()!;
    expect(active).toMatchObject({
      presetName: '提炼实验 A',
      template: '模板 {{outlineWorkflow}}',
      outlineSection: '纪律段 A',
      baseTemplateHash: 'abc123',
    });
    expect(active.activatedAt).toBeGreaterThanOrEqual(before);
    expect(activePromptRunOptions()).toEqual({
      systemPromptTemplate: '模板 {{outlineWorkflow}}',
      systemPromptOutlineSection: '纪律段 A',
    });
  });

  it('只调模板不调纪律段时不带 outlineSection（纪律段回落生产那一段）', () => {
    setActivePromptOverride({ presetName: 'B', template: 'T', baseTemplateHash: 'h' });
    expect(getActivePromptOverride()!.outlineSection).toBeUndefined();
    expect(activePromptRunOptions()).toEqual({ systemPromptTemplate: 'T' });
  });

  it('取消生效后回到没有生效预设', () => {
    setActivePromptOverride({ presetName: 'B', template: 'T', baseTemplateHash: 'h' });
    clearActivePromptOverride();
    expect(getActivePromptOverride()).toBeNull();
  });

  it('坏 JSON / 缺字段一律当没有生效预设，不抛', () => {
    localStorage.setItem(ACTIVE_KEY, '{ 不是 JSON');
    expect(getActivePromptOverride()).toBeNull();

    localStorage.setItem(ACTIVE_KEY, JSON.stringify({ presetName: '缺模板' }));
    expect(getActivePromptOverride()).toBeNull();

    localStorage.setItem(ACTIVE_KEY, JSON.stringify(['数组也不是它']));
    expect(getActivePromptOverride()).toBeNull();
  });

  it('缺 baseTemplateHash / activatedAt 的历史数据仍可用（模板本身才是要紧的）', () => {
    localStorage.setItem(ACTIVE_KEY, JSON.stringify({ presetName: '老数据', template: 'T' }));
    expect(getActivePromptOverride()).toEqual({
      presetName: '老数据', template: 'T', baseTemplateHash: '', activatedAt: 0,
    });
  });
});

describe('最近一次真实运行的 prompt', () => {
  it('没跑过即 null；记一次后往返一致', () => {
    expect(getLastRealRunPrompt()).toBeNull();
    recordLastRealRunPrompt({ text: 'SYSTEM 全文', at: 1770000000000, presetName: '提炼实验 A' });
    expect(getLastRealRunPrompt()).toEqual({
      text: 'SYSTEM 全文', at: 1770000000000, presetName: '提炼实验 A',
    });
  });

  it('没有生效预设时记 null（跑的是生产 prompt），后一次覆盖前一次', () => {
    recordLastRealRunPrompt({ text: '第一次', at: 1, presetName: 'A' });
    recordLastRealRunPrompt({ text: '第二次', at: 2, presetName: null });
    expect(getLastRealRunPrompt()).toEqual({ text: '第二次', at: 2, presetName: null });
  });

  it('坏数据当没记过', () => {
    localStorage.setItem(LAST_RUN_KEY, '半条 JSON');
    expect(getLastRealRunPrompt()).toBeNull();
    localStorage.setItem(LAST_RUN_KEY, JSON.stringify({ at: 1 }));
    expect(getLastRealRunPrompt()).toBeNull();
  });
});
