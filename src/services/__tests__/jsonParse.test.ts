// @vitest-environment node
/**
 * jsonParse.test.ts — parseJsonLoose 多级容错解析单测（阅读 agent 延迟优化专项 D）
 *
 * 覆盖 answer/reviewServiceV2.ts 依赖的常见 LLM JSON 输出毛病：markdown 代码栅栏包裹、
 * 尾逗号、前后夹带解释性文本，以及三者组合。目的是锁定"本地能修的不再调模型"这条
 * 降载路径确实覆盖了这些常见形态。
 */
import { describe, expect, it } from 'vitest';
import { parseJsonLoose } from '../jsonParse';

describe('parseJsonLoose', () => {
  it('直接合法 JSON', () => {
    expect(parseJsonLoose('{"checks":[]}')).toEqual({ checks: [] });
  });

  it('剥离 ```json 代码栅栏', () => {
    const text = '```json\n{"checks":[{"code":"fabricated_fact"}]}\n```';
    expect(parseJsonLoose(text)).toEqual({ checks: [{ code: 'fabricated_fact' }] });
  });

  it('剥离不带语言标注的 ``` 代码栅栏', () => {
    const text = '```\n{"checks":[]}\n```';
    expect(parseJsonLoose(text)).toEqual({ checks: [] });
  });

  it('容忍对象内的尾逗号', () => {
    const text = '{"checks":[{"code":"fabricated_fact","severity":"material",}],}';
    expect(parseJsonLoose(text)).toEqual({
      checks: [{ code: 'fabricated_fact', severity: 'material' }],
    });
  });

  it('容忍数组内的尾逗号', () => {
    const text = '{"checks":[{"code":"a"},{"code":"b"},]}';
    expect(parseJsonLoose(text)).toEqual({ checks: [{ code: 'a' }, { code: 'b' }] });
  });

  it('容忍 JSON 前后夹带的解释性文本', () => {
    const text = '这是审查结果：\n{"checks":[]}\n以上是完整输出，谢谢。';
    expect(parseJsonLoose(text)).toEqual({ checks: [] });
  });

  it('组合场景：代码栅栏 + 前后杂散文本 + 尾逗号', () => {
    const text = [
      '好的，以下是我的审查结论：',
      '```json',
      '{"checks":[{"code":"citation_mismatch","severity":"material",}],}',
      '```',
      '如有问题欢迎指出。',
    ].join('\n');
    expect(parseJsonLoose(text)).toEqual({
      checks: [{ code: 'citation_mismatch', severity: 'material' }],
    });
  });

  it('彻底非法输出抛错', () => {
    expect(() => parseJsonLoose('这不是合法 JSON，也没有大括号')).toThrow('JSON 解析失败');
  });

  it('截断的 JSON（未闭合）仍然抛错，不静默返回部分结果', () => {
    expect(() => parseJsonLoose('{"checks":[{"code":"fabricated_fact","analysis":"半句话被截断')).toThrow();
  });
});
