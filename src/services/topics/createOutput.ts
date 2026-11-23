/**
 * createOutput — 主题工作台「新建文档」的落盘口径（主题书架合并 · 批 4）。
 *
 * 文档 = `输出/` 下的一篇 markdown，页头 `topic` 写主题：文档属于哪个主题，只看这一条
 * （单一归属，恰好一个；正文里链到主题的 `[[…]]` 只是引用，见 outputTopicRels），正文本身开局是空的。
 * 文件名从「未命名页面」（英文界面「Untitled page」）起，重名依次试「未命名页面 2」「未命名页面 3」……起名前缀可换（存量研究笔记迁移过来时用）。
 * 刷新文件树、索引与开标签留给调用方。
 *
 * 主题即文件夹布局：文档落在主题文件夹里（opts.dirRel 指定子文件夹，缺省主题根；没有主题落 `待整理/`），
 * 归属由所在文件夹决定，页头不写 topic，只写 created_at。
 */

import { yamlListValue } from '@/services/wiki/frontmatter';
import type { PageAttribution } from './createKnowledge';
import { markUserEdit } from '@/services/wiki/pageAttribution';
import { OUTPUT_DIR } from '@/services/wiki/wikiIndex';
import { createFile, ensureDir } from '@/services/wiki/wikiService';
import { isWikiLayoutV2 } from '@/services/wiki/wikiLayoutFlag';
import { INBOX_DIR, TOPIC_FILE } from '@/services/wiki/wikiLayout';
import { formatDay } from './createKnowledge';
import i18n, { currentUiLanguage, type UiLanguage } from '@/i18n';

/** 新建文档的默认名（落盘文件名）：按新建当时的界面语言起，之后不随语言变 */
const UNTITLED_OUTPUT_NAMES: Record<UiLanguage, string> = {
  zh: '未命名页面', // i18n-exception: 落盘的默认文件名，中文界面新建时用，也用来认出自动起的名字
  en: 'Untitled page',
};
/** 改叫「页面」之前新建的文档用的起名前缀：盘上还有这样起名的存量文件 */
// i18n-exception: 盘上存量文件的起名前缀，只用来识别
export const LEGACY_UNTITLED_OUTPUT = '未命名文档';
// i18n-exception: 叫「总结」那一阵的默认名，只用来识别
const LEGACY_UNTITLED_SUMMARY = ['未命名总结', 'Untitled summary'];

/** 认作「自动起的名字」的前缀：两种语言的默认名 + 旧前缀，不论当前界面语言 */
const UNTITLED_OUTPUT_PREFIXES = [...Object.values(UNTITLED_OUTPUT_NAMES), LEGACY_UNTITLED_OUTPUT, ...LEGACY_UNTITLED_SUMMARY];

/** 新建文档的默认名，默认取当前界面语言 */
export function untitledOutputName(lang: UiLanguage = currentUiLanguage()): string {
  return UNTITLED_OUTPUT_NAMES[lang];
}

/** 标题是不是新建时自动起的名字（中英默认名与旧前缀，可带重名序号） */
export function isUntitledOutputTitle(title: string): boolean {
  return UNTITLED_OUTPUT_PREFIXES.some(name => title === name || new RegExp(`^${name} \\d+$`).test(title));
}

/** 盘上已知路径之外，createFile 撞上重名时最多再往后试几个名字 */
const CREATE_RETRIES = 5;

/** 第一个没被占用的文档路径；name 是起名前缀，重名依次加 2、3 */
export function nextOutputRel(taken: Iterable<string>, name: string = untitledOutputName(), dir: string = OUTPUT_DIR): string {
  const used = new Set([...taken].map(rel => rel.toLowerCase()));
  for (let n = 1; ; n++) {
    const file = `${n === 1 ? name : `${name} ${n}`}.md`;
    // 新布局主题文件夹里的「主题.md」是主题本身，文档不能叫这个名字
    if (dir !== OUTPUT_DIR && file === TOPIC_FILE) continue;
    const rel = `${dir}/${file}`;
    if (!used.has(rel.toLowerCase())) return rel;
  }
}

/** 新布局文档的初始内容：归属看文件夹，页头只记 created_at */
export function folderOutputFileContent(today: Date = new Date()): string {
  return `---\ncreated_at: ${formatDay(today)}\n---\n\n`;
}

/** 新文档的初始内容：页头 topic 写主题，正文留空 */
export function outputFileContent(topicTitle: string): string {
  return `---\ntopic: ${yamlListValue(topicTitle)}\n---\n\n`;
}

/**
 * 落一篇新文档，返回它的 rel。taken = 调用方已知占用的路径（索引 + 文件树）；
 * opts.name 换起名前缀、opts.body 给初始正文（存量研究笔记迁移过来时用）；
 * opts.attribution 传 'none' 就不记用户编辑（MCP 写的页面靠 reconcile 对账认）
 */
export async function createTopicOutput(
  root: string,
  topicTitle: string,
  taken: Iterable<string>,
  opts?: CreateOutputOptions,
): Promise<string> {
  const used = new Set(taken);
  const first = planTopicOutput(root, topicTitle, used, opts);
  if (first.folder) await ensureDir(root, first.dir);
  let lastError: unknown;
  for (let attempt = 0; attempt <= CREATE_RETRIES; attempt++) {
    const rel = nextOutputRel(used, opts?.name, first.dir);
    try {
      await createFile(root, rel, first.content);
    } catch (e) {
      // 索引与文件树之外还有同名文件（外部刚建的）：换下一个名字再试
      lastError = e;
      used.add(rel);
      continue;
    }
    if (opts?.attribution !== 'none') {
      await markUserEdit(root, rel, first.content).catch(() => { /* 归属记不上不影响新建 */ });
    }
    return rel;
  }
  throw lastError instanceof Error ? lastError : new Error(i18n.t('topics:errors.createOutputFailed'));
}

export interface CreateOutputOptions {
  name?: string;
  body?: string;
  attribution?: PageAttribution;
  dirRel?: string;
}

/**
 * 先算好新页面落在哪、内容是什么，不碰磁盘：界面拿它立刻把这一行放进目录、打开标签，
 * 再交给 writePlannedOutput 落盘（主题工作区「新建页面」不让用户等磁盘）。
 */
export function planTopicOutput(
  root: string,
  topicTitle: string,
  taken: Iterable<string>,
  opts?: Pick<CreateOutputOptions, 'name' | 'body' | 'dirRel'>,
): { rel: string; content: string; dir: string; folder: boolean } {
  const folder = isWikiLayoutV2(root);
  const dir = folder ? (opts?.dirRel?.replace(/\/+$/, '') || topicTitle.trim() || INBOX_DIR) : OUTPUT_DIR;
  const content = (folder ? folderOutputFileContent() : outputFileContent(topicTitle)) + (opts?.body ?? '');
  return { rel: nextOutputRel(taken, opts?.name, dir), content, dir, folder };
}

/** 把 planTopicOutput 算好的那一页落盘：git 提交在后台排队；记「用户写的」也不等。名字被外面占了就抛错，不换名 */
export async function writePlannedOutput(root: string, plan: { rel: string; content: string; dir: string; folder: boolean }): Promise<void> {
  if (plan.folder) await ensureDir(root, plan.dir);
  await createFile(root, plan.rel, plan.content, { background: true });
  void markUserEdit(root, plan.rel, plan.content).catch(() => { /* 归属记不上不影响新建 */ });
}
