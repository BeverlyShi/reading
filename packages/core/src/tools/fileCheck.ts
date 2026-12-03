/**
 * tools/fileCheck.ts — 文件工具写完 wiki 里一个 .md 之后跑的检查（Agent 系统重构第 1 批）。
 *
 * 内置助手不再用 edit_page，直接用 write / edit 写页面文件；文件照样写进去，这里把 edit_page 写入时那套检查
 * 搬到写完之后：问题和改法回给模型，让它自己再改。分三种文件：
 *  - 速递 digests/<日期>.md：digestRules 的全部规则；通过就把规范化后的全文交回调用方写回（见 checkDigestFile）；
 *  - 组件 .reading/components/<id>.md：模块代码块的结构、属性与编译检查；
 *  - wiki 根的「主题介绍.md」：每行括号里的研究状态只能是 待研究 / 研究中 / 阶段完成（写成别的，app 读不出状态，
 *    整段会被当成简介）；它不是页面，不跑页面检查（开头那个「# 主题介绍」本来就有，不算重复标题）；
 *  - 页面（其余不在隐藏目录里的 .md）：checkPageMarkdown。
 * 隐藏目录（`.` 开头的段）里别的文件、非 .md 文件不查。
 */

import { DIGEST_DIR, isDigestDate } from './digest.js';
import { checkPageMarkdown } from './editPage.js';
import type { McpToolDeps, McpUiLanguage } from './types.js';
import { checkDigestFile } from './writeFeedDigest.js';

/** 「我的组件」目录（同 wiki/components.ts 的 COMPONENTS_DIR；那个文件用 node:fs，工具层在浏览器里也跑，不引它） */
const COMPONENTS_DIR = '.reading/components';

export interface WikiFileCheck {
  /** 问题与改法，空 = 没问题 */
  problems: string[];
  /** 不算问题的提醒（如用户改过这一天的速递） */
  notes: string[];
  /** 要写回的规范化全文（只有速递通过检查时有） */
  rewrite?: string;
}

/** wiki 根的主题介绍文件 */
export const TOPIC_INTRO_REL = '主题介绍.md';

/** 主题介绍里括号能写的研究状态（固定中文，不随界面语言变） */
export const INTRO_STATUSES = ['待研究', '研究中', '阶段完成'] as const;

/** 主题介绍里一行主题：`- [[名字]]（状态）：简介` */
const INTRO_STATUS_LINE = /^[ \t]*[-*+][ \t]+\[\[([^[\]\n|#]+)(?:[|#][^[\]\n]*)?\]\][ \t]*[（(]([^）)\n]*)[）)]/;

/**
 * 主题介绍每一行的状态检查：返回问题（空 = 没问题）。给了 before 就只查这次新写、改过的行：
 * 原来就有的毛病不报，免得模型顺手去改用户没让改的行（2026-11-23 重跑：删主题时顺手改了别的主题的状态）。
 */
export function checkTopicIntro(content: string, lang: McpUiLanguage = 'zh', before: string | null = null): string[] {
  const problems: string[] = [];
  const old = new Set(before ? before.split(/\r?\n/).map(line => line.trim()) : []);
  for (const line of content.split(/\r?\n/)) {
    if (old.has(line.trim())) continue;
    const m = INTRO_STATUS_LINE.exec(line);
    if (!m) continue;
    const [, name, status] = m;
    if ((INTRO_STATUSES as readonly string[]).includes(status.trim())) continue;
    problems.push(lang === 'en'
      ? `In the line for [[${name.trim()}]], the status in brackets is "${status}"; it can only be one of 待研究 / 研究中 / 阶段完成 (fixed Chinese values, never translated). Pick the closest one (e.g. "finished" → 阶段完成) and edit that line.`
      : `「${name.trim()}」那一行括号里写的是「${status}」：只能写 待研究 / 研究中 / 阶段完成 三者之一（固定写法，不翻译），选意思最接近的（比如「研究完成」→ 阶段完成），改掉那一行。`);
  }
  return problems;
}

/** 这个 wiki 相对路径是哪一类文件：page / digest / component / intro；不查的返回 null */
export function wikiFileKind(rel: string): 'page' | 'digest' | 'component' | 'intro' | null {
  const norm = rel.replace(/\\/g, '/').replace(/^\.\//, '');
  if (!/\.md$/i.test(norm)) return null;
  if (norm === TOPIC_INTRO_REL) return 'intro';
  const segs = norm.split('/');
  if (segs.length === 2 && segs[0] === DIGEST_DIR && isDigestDate(segs[1].replace(/\.md$/i, ''))) return 'digest';
  if (norm.startsWith(`${COMPONENTS_DIR}/`) && segs.length === 3) return 'component';
  if (segs.some(seg => seg.startsWith('.'))) return null;
  return 'page';
}

/** 页头里退役的页面类型：概念页 / 实体页已经取消，页面只有一种 */
const RETIRED_TYPE_LINE = /^type[ \t]*:[ \t]*['"]?(concept|entity)['"]?[ \t]*$/im;

/** 页头写了 `type: concept` / `type: entity`：返回问题，没有返回 null */
export function retiredPageTypeProblem(content: string, lang: McpUiLanguage = 'zh'): string | null {
  const head = /^---\r?\n([\s\S]*?)\r?\n---/.exec(content.replace(/^﻿/, ''));
  const m = head ? RETIRED_TYPE_LINE.exec(head[1]) : null;
  if (!m) return null;
  return lang === 'en'
    ? `The header has \`type: ${m[1]}\`. Concept and entity pages no longer exist; every page in a Topic folder is an ordinary page. Delete that type line with edit.`
    : `页头写了 \`type: ${m[1]}\`：已经没有概念页、实体页了，主题文件夹里的页面都是普通页面。用 edit 删掉这一行 type。`;
}

/** 一个 wiki 文件写完后的检查；before = 改前的全文（新文件为 null） */
export async function checkWikiFile(
  rel: string,
  content: string,
  before: string | null,
  deps: McpToolDeps,
  langArg?: McpUiLanguage,
): Promise<WikiFileCheck> {
  const kind = wikiFileKind(rel);
  if (!kind) return { problems: [], notes: [] };
  const lang = langArg ?? await deps.uiLanguage();
  if (kind === 'digest') {
    const date = rel.replace(/\\/g, '/').split('/').pop()!.replace(/\.md$/i, '');
    return checkDigestFile(date, content, before, deps);
  }
  if (kind === 'component') return { problems: await checkPageMarkdown(content, {}, lang), notes: [] };
  if (kind === 'intro') return { problems: checkTopicIntro(content, lang, before), notes: [] };
  const title = rel.replace(/\\/g, '/').split('/').pop()!.replace(/\.md$/i, '');
  const pages = deps.listWikiPages ? await deps.listWikiPages().catch(() => null) : null;
  const problems = await checkPageMarkdown(content, { title, before, pages }, lang);
  const retired = retiredPageTypeProblem(content, lang);
  return { problems: retired ? [retired, ...problems] : problems, notes: [] };
}
