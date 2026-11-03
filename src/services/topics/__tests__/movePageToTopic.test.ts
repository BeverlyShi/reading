import { describe, expect, it } from 'vitest';
import { topicPageTargetRel } from '../movePageToTopic';

describe('topicPageTargetRel', () => {
  it('总结进主题根、概念实体进 概念与实体/，撞名加序号，总结不能叫「主题」，空主题进待整理', () => {
    expect(topicPageTargetRel('output', '甲/综述.md', '乙', [])).toBe('乙/综述.md');
    expect(topicPageTargetRel('concept', '甲/概念与实体/记忆.md', '乙', ['乙/概念与实体/记忆.md'])).toBe('乙/概念与实体/记忆 2.md');
    expect(topicPageTargetRel('output', '甲/主题 2.md', '乙', [])).toBe('乙/主题 2.md');
    expect(topicPageTargetRel('output', '甲/sub/主题.md', '乙', [])).toBe('乙/主题 2.md');
    expect(topicPageTargetRel('entity', '甲/概念与实体/OpenAI.md', '', [])).toBe('待整理/概念与实体/OpenAI.md');
  });
});
