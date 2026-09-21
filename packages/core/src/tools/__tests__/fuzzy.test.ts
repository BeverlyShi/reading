/**
 * 按名字模糊匹配 + 不命中给候选（贯穿六件工具的规矩之一）。
 *
 * 盯三件事：唯一命中才算命中；**包含命中多个时绝不替用户挑一个**（评测用例「anthropic
 * 今天有啥」栽的就是这里）；一个都不像时按相似度给候选，中英文都要排得出来。
 */

import { describe, it, expect } from 'vitest';

import { ambiguousMessage, matchByName, noMatchMessage } from '../fuzzy.js';

const names = ['Anthropic Blog', 'Anthropic Research', 'Latent Space', '机器之心'];
const match = (query: string, items = names, max?: number) =>
  matchByName(query, items, name => name, max);

describe('matchByName', () => {
  it('唯一精确相等（忽略大小写与首尾空格）即命中', () => {
    expect(match('  latent space  ')).toEqual({ hit: 'Latent Space', candidates: [] });
  });

  it('唯一互相包含也算命中：说半截名字、或说得比名字还长都收', () => {
    expect(match('latent').hit).toBe('Latent Space');
    expect(match('Latent Space 播客').hit).toBe('Latent Space');
  });

  it('包含命中多个时不挑一个，把候选按名字长短还回去让模型问用户', () => {
    const result = match('anthropic');
    expect(result.hit).toBeNull();
    expect(result.candidates).toEqual(['Anthropic Blog', 'Anthropic Research']);
  });

  it('精确相等有重名时退回候选，不随便认第一个', () => {
    const result = match('重名', ['重名', '重名']);
    expect(result.hit).toBeNull();
    expect(result.candidates).toEqual(['重名', '重名']);
  });

  it('一个都不包含时按相似度给候选，毫不相干的不进候选', () => {
    const result = match('Anthropc Blg');
    expect(result.hit).toBeNull();
    expect(result.candidates[0]).toBe('Anthropic Blog');
    expect(result.candidates).not.toContain('机器之心');
  });

  it('中文同样排得出近邻（按字符二元组，不依赖分词）', () => {
    const result = match('机器学习之心', ['机器之心', 'Latent Space']);
    expect(result.candidates[0]).toBe('机器之心');
  });

  it('候选条数有上限，默认 5 条，多了只会占模型的上下文', () => {
    const many = Array.from({ length: 9 }, (_, i) => `源 ${i}`);
    expect(match('源', many).candidates).toHaveLength(5);
    expect(match('源', many, 2).candidates).toHaveLength(2);
  });

  it('空 query 直接当没命中，不去扫全表', () => {
    expect(match('   ')).toEqual({ hit: null, candidates: [] });
  });
});

describe('报错文案', () => {
  it('不命中时列出相近的名字', () => {
    expect(noMatchMessage('来源', 'anthropic', ['Anthropic Blog', 'Anthropic Research']))
      .toBe('没有叫「anthropic」的来源，相近的有：Anthropic Blog、Anthropic Research');
  });

  it('连相近的都没有时也要说清，别让模型以为是自己参数写错了', () => {
    expect(noMatchMessage('主题', 'xyz', []))
      .toBe('没有叫「xyz」的主题，库里也没有相近的名字');
  });

  it('命中多个时把选择权交回用户', () => {
    expect(ambiguousMessage('来源', 'anthropic', ['Anthropic Blog', 'Anthropic Research']))
      .toBe('「anthropic」匹配到多个来源：Anthropic Blog、Anthropic Research，请让用户指明是哪一个');
  });
});
