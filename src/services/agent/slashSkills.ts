/**
 * slashSkills.ts — 助手输入框开头的「/技能」：菜单里列哪些技能、怎么认技能词、发出去前怎么换成 Pi 认的写法。
 *
 * 输入框里显示的是界面语言的技能词（`/学习计划`），发给助手时换成 `/skill:<id>`，Pi 会把那个技能的
 * SKILL.md 全文包进这条消息（见 packages/agent 的 Pi `_expandSkillCommand`）。两种语言的技能词和 id 本身都认，
 * 换了界面语言后老消息照样认得出。只有开头、完整、后面跟空白（或结尾）的技能词才算。
 */

import { ClipboardCheck, GraduationCap, type LucideIcon } from '@/components/ui/icons';
import i18n from '@/i18n';

export interface SlashSkill {
  /** Pi 里的技能名（packages/agent/.pi/skills/<id>） */
  id: string;
  /** 文案在 agent namespace 的 skills.<key> 下：command / title / desc / hint */
  key: 'learningPlan' | 'unitAssessment';
  icon: LucideIcon;
  /** 菜单筛选额外认的词（拼音、近义词） */
  aliases: string[];
}

export const SLASH_SKILLS: SlashSkill[] = [
  {
    id: 'learning-plan',
    key: 'learningPlan',
    icon: GraduationCap,
    // i18n-exception: 菜单筛选匹配用户打的中文 / 拼音，不是界面文案
    aliases: ['学习', '计划', '路线', '研究', 'xuexi', 'jihua', 'xxjh', 'xx', 'learn', 'plan'],
  },
  {
    // 在学习计划的单元页、作答页里用：自动绑定到这个单元（见 services/agent/assessmentBinding）
    id: 'unit-assessment',
    key: 'unitAssessment',
    icon: ClipboardCheck,
    // i18n-exception: 菜单筛选匹配用户打的中文 / 拼音，不是界面文案
    aliases: ['测评', '出题', '批改', '测试', '自测', 'ceping', 'chuti', 'pigai', 'dycp', 'quiz', 'grade', 'test'],
  },
];

const SKILL_LANGS = ['zh', 'en'] as const;

const tx = (key: string, lng?: string): string =>
  (i18n.t as (k: string, o?: Record<string, string>) => string)(`agent:${key}`, lng ? { lng } : undefined);

/** 当前界面语言下的显示文案 */
export function skillText(skill: SlashSkill): { command: string; title: string; desc: string; hint: string } {
  return {
    command: tx(`skills.${skill.key}.command`),
    title: tx(`skills.${skill.key}.title`),
    desc: tx(`skills.${skill.key}.desc`),
    hint: tx(`skills.${skill.key}.hint`),
  };
}

/** 认得出的技能词（不带 /）：两种语言的命令词 + id，长的在前 */
function commandWords(skill: SlashSkill): string[] {
  const words = new Set([...SKILL_LANGS.map(lng => tx(`skills.${skill.key}.command`, lng)), skill.id]);
  return [...words].filter(Boolean).sort((a, b) => b.length - a.length);
}

/** 文字开头是一个完整的技能词（后面是空格、换行或结尾）：哪个技能、技能词多长（含 /）；否则 null */
export function skillTokenAt(text: string): { skill: SlashSkill; length: number } | null {
  if (!text.startsWith('/')) return null;
  for (const skill of SLASH_SKILLS) {
    for (const word of commandWords(skill)) {
      const token = `/${word}`;
      if (text === token || text.startsWith(`${token} `) || text.startsWith(`${token}\n`)) return { skill, length: token.length };
    }
  }
  return null;
}

/** 拆成「哪个技能 + 后面用户自己的话」；开头没有技能词就是 skill = null、原样返回 */
export function splitSkillText(text: string): { skill: SlashSkill | null; text: string } {
  const token = skillTokenAt(text);
  if (!token) return { skill: null, text };
  return { skill: token.skill, text: text.slice(token.length).replace(/^\s+/, '') };
}

/**
 * 发给助手的写法：开头的技能词换成 `/skill:<id>`，后面的话原样接上。
 * 技能名后面总留一个空格：后面没话、只跟着引用 / 附件段时，Pi 靠这个空格切出技能名
 */
export function toWireText(text: string): string {
  const { skill, text: rest } = splitSkillText(text);
  return skill ? `/skill:${skill.id} ${rest}` : text;
}

/** 由技能 id + 用户的话拼回输入框里的写法（重发时用）；不认识的 id 就只要那句话 */
export function typedSkillText(skillId: string | undefined, text: string): string {
  const skill = SLASH_SKILLS.find(s => s.id === skillId);
  if (!skill) return text;
  const command = skillText(skill).command;
  return text ? `/${command} ${text}` : `/${command}`;
}

export function slashSkillById(id: string | undefined): SlashSkill | undefined {
  return SLASH_SKILLS.find(s => s.id === id);
}

/** 菜单筛选：/ 后面打的字（空 = 全部），命令词、名字、id、别名里包含就算 */
export function matchSlashSkills(query: string): SlashSkill[] {
  const q = query.trim().toLowerCase();
  if (!q) return SLASH_SKILLS;
  return SLASH_SKILLS.filter(skill => {
    const keys = [
      ...commandWords(skill),
      ...SKILL_LANGS.map(lng => tx(`skills.${skill.key}.title`, lng)),
      ...skill.aliases,
    ];
    return keys.some(k => k.toLowerCase().includes(q));
  });
}
