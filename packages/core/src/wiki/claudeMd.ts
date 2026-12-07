/**
 * claudeMd — wiki 根 CLAUDE.md 的分区（架构 v2 · R2）。
 *
 * CLAUDE.md 分两块：
 *  - **维护区**：两个注释标记之间，由 app 写，内容是页面规范全文（rules 真源 wikiRules）。开始标记里记规范正文的指纹与语言；
 *    规范更新时只重写这一块。指纹对不上 = 有人改过维护区：改过的那份先挪进用户区（标题注明挪出日期），再换新。
 *  - **用户区**：标记之外的全部，app 不改。用户说「记住……」写进来的「## 记住的事」就在这里；内置助手每轮带上整个用户区。
 *
 * 还没分区的老文件（upgradeClaudeMd，由内容迁移 claude-md-sections 调）：
 *  - 和历史模板逐字一致 → 整份换成新格式；
 *  - 改过 → 按二级标题切节：模板里有的节（认识的）由维护区接替、丢掉；不认识的节原样进用户区；开头的说明段同模板就丢、改过就留。
 * 改之前由调用方把旧文件整份备份（见 migrations/claudeMd.ts）。写进用户 wiki 的数据，不走界面翻译。
 */

import { createHash } from 'node:crypto';

import { wikiRuleList, wikiRules, type WikiRulesLang } from '../rules/index.js';
import { SEED_CLAUDE, SEED_CLAUDE_EN, SEED_CLAUDE_LEGACY, SEED_CLAUDE_LEGACY_EN } from './seed.js';

export const CLAUDE_MD_REL = 'CLAUDE.md';

const START_RE = /^<!-- reading:rules:start v=([0-9a-f]{12}) lang=(zh|en) -->[ \t]*$/m;
const END_LINE = '<!-- reading:rules:end -->';
const END_RE = /^<!-- reading:rules:end -->[ \t]*$/m;

/** 用户区里放「记住……」的那一节的标题 */
// i18n-exception: 写进用户 wiki 的规范文件（落盘数据）
export const REMEMBER_HEADING: Record<WikiRulesLang, string> = { zh: '## 记住的事', en: '## Things to remember' };

/** 改过的老规范（迁移前）与维护区以前出现过的一级标题、二级标题：认识的节由维护区接替 */
const HISTORICAL_TEMPLATES = [SEED_CLAUDE_LEGACY, SEED_CLAUDE_LEGACY_EN, SEED_CLAUDE, SEED_CLAUDE_EN];
const EXTRA_KNOWN_HEADINGS = [
  // 迁新布局时插在改过的 CLAUDE.md 开头的说明（src/services/wiki/migrateWikiLayout.ts）
  // i18n-exception: 写进用户 wiki 的规范文件（落盘数据）
  '目录约定已更新（主题即文件夹）',
  'Folder conventions updated (each topic is a folder)',
];

function sha12(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 12);
}

/** 维护区正文（两个标记之间，不含标记） */
export function managedBody(lang: WikiRulesLang): string {
  const head = lang === 'en'
    ? '# Wiki Maintenance Guide\n\n> This block is maintained by Reading: it is replaced whenever the app updates its page rules, and edits made here are moved below. Put your own rules under "Things to remember" below.'
    // i18n-exception: 写进用户 wiki 的规范文件（落盘数据）
    : '# Wiki 维护规范\n\n> 这一段由 Reading 维护：app 更新页面规范时整段换新，在这里改的内容会被挪到下面。自己的规矩写在下面「记住的事」里。';
  return `${head}\n\n${wikiRules(lang)}`;
}

/** 维护区整块（含首尾标记） */
export function managedBlock(lang: WikiRulesLang): string {
  const body = managedBody(lang);
  return `<!-- reading:rules:start v=${sha12(body)} lang=${lang} -->\n${body}\n${END_LINE}`;
}

/** 新 wiki 的 CLAUDE.md：维护区 + 空的「记住的事」 */
export function freshClaudeMd(lang: WikiRulesLang): string {
  return `${managedBlock(lang)}\n\n${REMEMBER_HEADING[lang]}\n`;
}

interface Parsed {
  lang: WikiRulesLang;
  hash: string;
  body: string;
  /** 用户区（标记之外的两段，各自 trim 过） */
  before: string;
  after: string;
}

function parseManaged(text: string): Parsed | null {
  const start = START_RE.exec(text);
  if (!start) return null;
  const rest = text.slice(start.index + start[0].length);
  const end = END_RE.exec(rest);
  if (!end) return null;
  return {
    lang: start[2] as WikiRulesLang,
    hash: start[1],
    body: rest.slice(0, end.index).replace(/^\r?\n/, '').replace(/\r?\n$/, ''),
    before: text.slice(0, start.index).trim(),
    after: rest.slice(end.index + end[0].length).trim(),
  };
}

/** 用户区全文（维护区之外的部分，trim 过）；还没分区返回 null */
export function claudeMdUserArea(text: string): string | null {
  const parsed = parseManaged(text);
  if (!parsed) return null;
  return [parsed.before, parsed.after].filter(Boolean).join('\n\n');
}

/** 标题全降两级（`#` → `###`），挪进用户区的旧内容不和用户区自己的节抢层级 */
function demoted(text: string): string {
  let fence = false;
  return text
    .split('\n')
    .map(line => {
      if (/^\s*(```|~~~)/.test(line)) fence = !fence;
      return !fence && /^#{1,4}\s/.test(line) ? `##${line}` : line;
    })
    .join('\n');
}

interface Section {
  /** `## ` 后面的标题（开头段为 null） */
  heading: string | null;
  text: string;
}

/** 按行首 `## ` 切节（代码块里的不算）；开头段 heading 为 null */
function splitSections(text: string): Section[] {
  const out: Section[] = [];
  let cur: Section = { heading: null, text: '' };
  let fence = false;
  const lines: string[] = [];
  const flush = () => {
    cur.text = lines.join('\n');
    out.push(cur);
    lines.length = 0;
  };
  for (const line of text.split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(line)) fence = !fence;
    const m = !fence ? /^##\s+(.+?)\s*#*\s*$/.exec(line) : null;
    if (m && !line.startsWith('###')) {
      flush();
      cur = { heading: m[1], text: '' };
    }
    lines.push(line);
  }
  flush();
  return out;
}

// 维护区自己的节与标题也认：标记被编辑器弄丢了（整份当老文件拆）时不会把规范复制一份进用户区
const MANAGED_TITLES = ['# Wiki 维护规范', '# Wiki Maintenance Guide'];
const MANAGED_INTRO = /^> (这一段由 Reading 维护|This block is maintained by Reading)/;
const KNOWN_HEADINGS = new Set([
  ...HISTORICAL_TEMPLATES.flatMap(t => splitSections(t).map(s => s.heading).filter((h): h is string => h !== null)),
  ...EXTRA_KNOWN_HEADINGS,
  ...(['zh', 'en'] as const).flatMap(lang => wikiRuleList(lang).map(rule => rule.section)),
]);
const TEMPLATE_PREAMBLES = HISTORICAL_TEMPLATES.map(t => splitSections(t)[0].text.trim());
const TEMPLATE_TITLES = new Set([...TEMPLATE_PREAMBLES.map(p => p.split('\n')[0].trim()), ...MANAGED_TITLES]);

/** 老文件（没分区）里留给用户区的部分 */
function keptFromLegacy(text: string): string {
  const kept: string[] = [];
  for (const section of splitSections(text)) {
    const body = section.text.trim();
    if (!body) continue;
    if (section.heading === null) {
      if (TEMPLATE_PREAMBLES.includes(body)) continue;
      const [first, ...rest] = body.split('\n');
      if (TEMPLATE_TITLES.has(first.trim())) {
        const remainder = rest.filter(line => !MANAGED_INTRO.test(line) && !/^<!-- reading:rules:/.test(line)).join('\n').trim();
        if (remainder && !TEMPLATE_PREAMBLES.some(p => p.split('\n').slice(1).join('\n').trim() === remainder)) kept.push(remainder);
        continue;
      }
      kept.push(body);
      continue;
    }
    if (KNOWN_HEADINGS.has(section.heading)) continue;
    kept.push(body);
  }
  return kept.join('\n\n');
}

/** 老文件是哪种语言写的（看不出用界面语言） */
function legacyLang(text: string, fallback: WikiRulesLang): WikiRulesLang {
  if (/^# Wiki Maintenance Guide/m.test(text) || /^##\s+Things to remember/m.test(text)) return 'en';
  if (/^# Wiki 维护规范/m.test(text) || /^##\s+记住的事/m.test(text)) return 'zh';
  return fallback;
}

export interface ClaudeMdUpgrade {
  text: string;
  /**
   * fresh = 没有文件或空文件；template = 逐字等于历史模板；split = 改过的老文件按节拆开；
   * refresh = 维护区换新（规范更新）；edited = 维护区被改过，挪进用户区再换新
   */
  kind: 'fresh' | 'template' | 'split' | 'refresh' | 'edited';
}

/**
 * 把 CLAUDE.md 升到当前格式与当前规范。已经是最新返回 null。
 * today = 「挪出日期」写的日期（YYYY-MM-DD）
 */
export function upgradeClaudeMd(text: string | null, fallbackLang: WikiRulesLang, today: string): ClaudeMdUpgrade | null {
  if (text === null || !text.trim()) return { text: freshClaudeMd(fallbackLang), kind: 'fresh' };
  const parsed = parseManaged(text);
  if (parsed) {
    const lang = parsed.lang;
    const edited = sha12(parsed.body) !== parsed.hash;
    const current = managedBody(lang);
    if (!edited && parsed.body === current && !parsed.before) return null;
    const moved = edited
      ? `${lang === 'en'
        ? `## Edited copy of the maintained guide (moved out on ${today}; the guide above is what applies)`
        // i18n-exception: 写进用户 wiki 的规范文件（落盘数据）
        : `## 维护区里改过的内容（${today} 挪出，以上方维护区为准）`}\n\n${demoted(parsed.body)}`
      : '';
    const user = [moved, parsed.before, parsed.after].filter(Boolean).join('\n\n');
    return { text: `${managedBlock(lang)}\n\n${user}\n`, kind: edited ? 'edited' : 'refresh' };
  }
  const lang = legacyLang(text, fallbackLang);
  if (HISTORICAL_TEMPLATES.includes(text)) return { text: freshClaudeMd(lang), kind: 'template' };
  const kept = keptFromLegacy(text);
  const user = kept || REMEMBER_HEADING[lang];
  return { text: `${managedBlock(lang)}\n\n${user}\n`, kind: 'split' };
}
