// @vitest-environment node
/**
 * triageTopic：没有主题的资料收进固定主题「待整理」；在「待整理」又在别的主题里的从「待整理」摘掉（单一归属自愈）。
 */
import { describe, expect, it } from 'vitest';
import type { WikiIndex, WikiPage } from '@/services/wiki/wikiIndex';
import { isTriageTopic, TRIAGE_TOPIC_REL, triagePlan } from '../triageTopic';

function question(rel: string, bookIds: string[]): WikiPage {
  return { rel, type: 'question', bookIds, linkNames: [] } as unknown as WikiPage;
}

function indexOf(pages: WikiPage[]): WikiIndex {
  return { byType: { question: pages }, byRel: new Map(pages.map(page => [page.rel, page])) } as unknown as WikiIndex;
}

describe('triagePlan', () => {
  it('不在任何主题里的资料要放进「待整理」，已有主题的不动', () => {
    const index = indexOf([question('questions/读书.md', ['a']), question(TRIAGE_TOPIC_REL, ['b'])]);
    expect(triagePlan(index, ['a', 'b', 'c'])).toEqual({ add: ['c'], remove: [] });
  });

  it('既在「待整理」又在别的主题里：从「待整理」摘掉', () => {
    const index = indexOf([question('questions/读书.md', ['a']), question(TRIAGE_TOPIC_REL, ['a', 'b'])]);
    expect(triagePlan(index, ['a', 'b'])).toEqual({ add: [], remove: ['a'] });
  });

  it('「待整理」还不存在时，没主题的资料照样列进要放的', () => {
    expect(triagePlan(indexOf([]), ['a'])).toEqual({ add: ['a'], remove: [] });
  });

  it('只认 questions/待整理.md 这一个文件', () => {
    expect(isTriageTopic(TRIAGE_TOPIC_REL)).toBe(true);
    expect(TRIAGE_TOPIC_REL).toBe('questions/待整理.md');
    expect(isTriageTopic('questions/待整理 2.md')).toBe(false);
    expect(isTriageTopic(null)).toBe(false);
  });
});
