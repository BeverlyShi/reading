/**
 * planUnitPage.ts — 学习计划单元页的确定性生成（学习计划改版批 3）。
 *
 * 用户在学习指南里点「去学习」时，app 按计划数据建出单元文件夹和单元页（不用模型）：学习目标模块、学习材料链接、
 * 交付模块。之后以页面为准（用户可以自己改材料）。学习计划技能的文档示例也照这个写法。
 * 纯函数，沙箱里的计划组件（src/components/wiki/modulePlanKit.tsx）和测试共用。
 */

export interface PlanMaterial {
  title: string;
  url: string;
  /** 看哪部分、为什么看 */
  note?: string;
  /** 预计分钟 */
  minutes?: number;
}

export interface UnitPageInput {
  id: string;
  title: string;
  hours?: number;
  materials?: readonly PlanMaterial[];
}

type Lang = 'zh' | 'en';

const WORDS = {
  zh: {
    goals: '学习目标',
    materials: '学习材料',
    deliverable: '交付',
    minutes: (n: number) => `约 ${n} 分钟`,
    sep: '：',
    end: '。',
    none: '计划里没有列材料。找到合适的资料可以导入这个单元，或者跟助手说一声。',
    hours: (n: number) => `预计 ${n} 小时。`,
  },
  en: {
    goals: 'Learning goals',
    materials: 'Study materials',
    deliverable: 'Deliverable',
    minutes: (n: number) => `about ${n} min`,
    sep: ': ',
    end: '.',
    none: 'The plan lists no materials. Import anything useful into this unit, or ask the assistant.',
    hours: (n: number) => `About ${n} hours.`,
  },
} as const;

/** 单元文件夹 / 单元页的名字：两位序号 + 标题（「03 Context Engineering」）；去掉文件名里不能有的字符 */
export function unitPageName(index: number, title: string): string {
  const clean = title.replace(/[/\\:*?"<>|]/g, ' ').replace(/\s+/g, ' ').trim().replace(/^\.+/, '');
  return `${String(index + 1).padStart(2, '0')} ${clean || 'Unit'}`;
}

/** 链接文字里的方括号、链接地址里的空格与括号转义，免得 Markdown 断掉 */
const linkText = (text: string) => text.replace(/([[\]\\])/g, '\\$1');
const linkUrl = (url: string) => url.trim().replace(/ /g, '%20').replace(/\(/g, '%28').replace(/\)/g, '%29');

function materialLine(m: PlanMaterial, lang: Lang): string {
  const w = WORDS[lang];
  const extra = [m.note?.trim(), m.minutes && m.minutes > 0 ? w.minutes(Math.round(m.minutes)) : ''].filter(Boolean).join(lang === 'en' ? ', ' : '，');
  return `- [${linkText((typeof m.title === 'string' ? m.title.trim() : '') || m.url.trim())}](${linkUrl(m.url)})${extra ? `${w.sep}${extra}${w.end}` : ''}`;
}

/** 模块编号：单元 id 转成小写字母数字和 -（模块编号的字符集），太长截断 */
function moduleId(prefix: string, unitId: string): string {
  const slug = unitId.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '') || 'unit';
  return `${prefix}-${slug}`.slice(0, 40);
}

/** 计划组件的模块代码块：只 import @/components/plan，由 app 直接放行权限 */
function moduleBlock(title: string, id: string, permissions: string[], component: string, unitId: string): string {
  const attrs = JSON.stringify({ version: 1, title, format: 'react', layout: 'block', width: 100, id, permissions });
  return [
    `\`\`\`reading-module ${attrs}`,
    `import { ${component} } from "@/components/plan"`,
    '',
    `export default function ${component}Module() {`,
    `  return <${component} unit=${JSON.stringify(unitId)} />`,
    '}',
    '```',
  ].join('\n');
}

/** 单元页正文：学习目标模块、学习材料列表、交付模块 */
export function buildUnitPageMarkdown(unit: UnitPageInput, lang: Lang = 'zh'): string {
  const w = WORDS[lang];
  const materials = (unit.materials ?? []).filter(m => m && typeof m.url === 'string' && m.url.trim());
  const parts = [
    ...(unit.hours && unit.hours > 0 ? [w.hours(unit.hours)] : []),
    `## ${w.goals}`,
    moduleBlock(w.goals, moduleId('goals', unit.id), ['data'], 'UnitGoals', unit.id),
    `## ${w.materials}`,
    materials.length ? materials.map(m => materialLine(m, lang)).join('\n') : w.none,
    `## ${w.deliverable}`,
    moduleBlock(w.deliverable, moduleId('deliverable', unit.id), ['files', 'data', 'assistant'], 'UnitDeliverable', unit.id),
  ];
  return `${parts.join('\n\n')}\n`;
}
