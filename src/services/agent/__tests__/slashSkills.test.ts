/**
 * slashSkills.test.ts — 输入框开头的 /技能：完整技能词才算（两种语言的词和 id 都认）、不存在 / 没打完的不算、
 * 换成 /skill:<id> 发出去、菜单筛选、重发时拼回输入框写法。
 */
import { describe, expect, it } from 'vitest';
import { matchSlashSkills, skillTokenAt, splitSkillText, toWireText, typedSkillText } from '../slashSkills';

describe('skillTokenAt', () => {
  it('完整技能词后面跟空格、换行或结尾才算', () => {
    expect(skillTokenAt('/学习计划')).toMatchObject({ skill: { id: 'learning-plan' }, length: 5 });
    expect(skillTokenAt('/学习计划 学 Rust')).toMatchObject({ length: 5 });
    expect(skillTokenAt('/学习计划\n第二行')).toMatchObject({ length: 5 });
  });

  it('英文命令词和 id 本身也认', () => {
    expect(skillTokenAt('/study-plan learn Rust')).toMatchObject({ skill: { id: 'learning-plan' }, length: 11 });
    expect(skillTokenAt('/learning-plan')).toMatchObject({ skill: { id: 'learning-plan' }, length: 14 });
  });

  it('没打完、打错、不存在、不在开头、紧跟着字的都不算', () => {
    expect(skillTokenAt('/学习')).toBeNull();
    expect(skillTokenAt('/翻译 这段')).toBeNull();
    expect(skillTokenAt('/学习计划表')).toBeNull();
    expect(skillTokenAt(' /学习计划')).toBeNull();
    expect(skillTokenAt('帮我 /学习计划')).toBeNull();
    expect(skillTokenAt('')).toBeNull();
  });
});

describe('toWireText / splitSkillText', () => {
  it('技能词换成 /skill:<id>，后面的话原样接上', () => {
    expect(toWireText('/学习计划 学 Rust，每周 5 小时')).toBe('/skill:learning-plan 学 Rust，每周 5 小时');
    expect(toWireText('/study-plan\nRust')).toBe('/skill:learning-plan Rust');
  });

  it('只有技能词：技能名后面留一个空格（后面接引用 / 附件段时 Pi 靠它切名字）', () => {
    expect(toWireText('/学习计划')).toBe('/skill:learning-plan ');
  });

  it('不是技能词原样返回', () => {
    expect(toWireText('/翻译 这段')).toBe('/翻译 这段');
    expect(toWireText('/学习 Rust')).toBe('/学习 Rust');
    expect(toWireText('你好')).toBe('你好');
  });

  it('拆成技能 + 用户的话', () => {
    expect(splitSkillText('/学习计划  学 Rust')).toMatchObject({ skill: { id: 'learning-plan' }, text: '学 Rust' });
    expect(splitSkillText('/翻译 x')).toEqual({ skill: null, text: '/翻译 x' });
  });

  it('重发时拼回输入框写法，拼出来的仍认得出', () => {
    expect(typedSkillText('learning-plan', '学 Rust')).toBe('/学习计划 学 Rust');
    expect(typedSkillText('learning-plan', '')).toBe('/学习计划');
    expect(typedSkillText(undefined, '你好')).toBe('你好');
    expect(toWireText(typedSkillText('learning-plan', '学 Rust'))).toBe('/skill:learning-plan 学 Rust');
  });
});

describe('matchSlashSkills', () => {
  it('空查询列全部；命令词、名字、拼音、英文都能筛到', () => {
    expect(matchSlashSkills('').map(s => s.id)).toEqual(['learning-plan', 'unit-assessment']);
    for (const q of ['学习', '计划', '制定', 'xx', 'xxjh', 'PLAN', 'study', 'learning-plan', '路线']) {
      expect(matchSlashSkills(q).map(s => s.id)).toEqual(['learning-plan']);
    }
    for (const q of ['单元测评', '测评', '批改', 'pigai', 'quiz', 'assess', 'unit-assessment']) {
      expect(matchSlashSkills(q).map(s => s.id)).toEqual(['unit-assessment']);
    }
  });

  it('单元测评：两种语言的命令词都认，发出去换成 /skill:unit-assessment', () => {
    expect(toWireText('/单元测评 出 5 道选择题')).toBe('/skill:unit-assessment 出 5 道选择题');
    expect(toWireText('/assess grade it')).toBe('/skill:unit-assessment grade it');
    expect(typedSkillText('unit-assessment', '批改')).toBe('/单元测评 批改');
  });

  it('筛不到就是空', () => {
    expect(matchSlashSkills('翻译')).toEqual([]);
    expect(matchSlashSkills('zz')).toEqual([]);
  });
});
