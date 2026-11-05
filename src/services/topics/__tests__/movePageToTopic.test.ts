import { describe, expect, it } from 'vitest';
import { topicPageTargetRel } from '../movePageToTopic';

describe('topicPageTargetRel', () => {
  it('总结、概念、实体都进主题根，撞名加序号，都不能叫「主题」，空主题进待整理', () => {
    expect(topicPageTargetRel('甲/综述.md', '乙', [])).toBe('乙/综述.md');
    expect(topicPageTargetRel('甲/概念与实体/记忆.md', '乙', ['乙/记忆.md'])).toBe('乙/记忆 2.md');
    expect(topicPageTargetRel('甲/主题 2.md', '乙', [])).toBe('乙/主题 2.md');
    expect(topicPageTargetRel('甲/sub/主题.md', '乙', [])).toBe('乙/主题 2.md');
    expect(topicPageTargetRel('甲/概念与实体/OpenAI.md', '', [])).toBe('待整理/OpenAI.md');
  });
});
