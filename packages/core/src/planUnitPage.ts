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
    sheet: '作答',
    sheetSuffix: '笔记',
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
    sheet: 'Answer sheet',
    sheetSuffix: 'Notes',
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

// ── 作答页（写笔记的交付，学习计划改版批 5） ─────────────────────────────

export interface SheetPrompt {
  id: string;
  q: string;
  hint?: string;
}

/** 作答页的名字：单元页名 + 「笔记」（「03 Context Engineering 笔记」）；unitPage 是单元页的名字（不带 .md） */
export function sheetPageName(unitPage: string, lang: Lang = 'zh'): string {
  return `${unitPage.replace(/\.md$/i, '')} ${WORDS[lang].sheetSuffix}`;
}

/** 题目里的换行压成空格（二级标题只能一行） */
const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim();

/**
 * 作答页正文：页顶作答页组件（状态、交给助手批改、批改意见），每题一个「## n. 题目」+ 引用块写作提示，
 * 题下留空让用户写。题号从 1 数，和批改意见里的「第 n 题」对得上。
 */
export function buildSheetMarkdown(unitId: string, prompts: readonly SheetPrompt[], lang: Lang = 'zh'): string {
  const w = WORDS[lang];
  const parts = [moduleBlock(w.sheet, moduleId('sheet', unitId), ['data', 'assistant'], 'DeliverableSheet', unitId)];
  prompts.forEach((p, i) => {
    parts.push(`## ${i + 1}. ${oneLine(p.q)}`);
    const hint = p.hint ? oneLine(p.hint) : '';
    if (hint) parts.push(`> ${hint}`);
  });
  return `${parts.join('\n\n')}\n`;
}

// ── 页面 ↔ 单元（计划组件和助手「/单元测评」自动绑定共用） ─────────────────────

/** 计划文件夹里的路径 → 相对主题目录（老结构 folder 为空，原样） */
export function pathInTopic(folder: string, path: string): string {
  const clean = path.replace(/^\/+/, '');
  return folder ? `${folder}/${clean}` : clean;
}

/** 进度里某个键记的页面路径（`{ page }`，相对计划文件夹）；没有为 null */
export function progressPage(progress: Readonly<Record<string, unknown>>, key: string): string | null {
  const entry = progress[key];
  const page = entry && typeof entry === 'object' ? (entry as { page?: unknown }).page : null;
  return typeof page === 'string' && page.trim() ? page : null;
}

export interface UnitRef {
  id: string;
  /** 老数据：单元页，相对计划文件夹 */
  page?: string;
}

/** 单元页建在哪（相对计划文件夹）：进度里的 page-<单元>（app 建的），老数据看 unit.page；还没建为 null */
export function unitPagePath(unit: UnitRef, progress: Readonly<Record<string, unknown>>): string | null {
  return progressPage(progress, `page-${unit.id}`) ?? (typeof unit.page === 'string' && unit.page.trim() ? unit.page : null);
}

const pageKey = (rel: string) => (/\.md$/i.test(rel) ? rel : `${rel}.md`).toLowerCase();

/**
 * 页面（相对 wiki 根，「主题/计划/01 基础/01 基础.md」）是哪个单元的单元页（role 'unit'）或作答页（'sheet'，进度里的 sheet-<单元>）。
 * 单元页、作答页路径相对计划文件夹，补上主题与计划文件夹再比，不分大小写、没写 .md 的补上。都不是返回 null。
 */
export function unitOfPagePath<U extends UnitRef>(
  units: readonly U[] | undefined,
  page: string,
  topic: string | null,
  folder: string,
  progress: Readonly<Record<string, unknown>>,
): { unit: U; index: number; role: 'unit' | 'sheet' } | null {
  if (!topic || !page || !units) return null;
  const here = pageKey(page);
  const matches = (path: string | null) => !!path && pageKey(`${topic}/${pathInTopic(folder, path)}`) === here;
  for (let index = 0; index < units.length; index++) {
    const unit = units[index];
    if (!unit || typeof unit.id !== 'string') continue;
    if (matches(unitPagePath(unit, progress))) return { unit, index, role: 'unit' };
    if (matches(progressPage(progress, `sheet-${unit.id}`))) return { unit, index, role: 'sheet' };
  }
  return null;
}
