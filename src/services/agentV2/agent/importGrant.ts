/**
 * agent/importGrant.ts — 导入来源白名单（写操作的运行时权限点）
 *
 * import_to_bookshelf 是这条循环里唯一的**写操作**：它真的会去读磁盘上那个文件、把内容送去
 * 建索引与 AI 归类（内容出本机）。而 `sources[].value` 是模型自由生成的字符串——执行器原先
 * 只判断「长得像 url 还是像路径」就照做，等于模型编一个 `~/Documents/合同.pdf` 出来就能把
 * 用户的私有文件送出去。
 *
 * 这与检索侧「模型不得生成资源 ID、每个 id 回库验真」是同一条纪律，只是加导入工具时没搬过来。
 * 本模块把那条纪律补上：**只有用户自己给过的东西才是合法来源**，其余一律 import_denied。
 * 与检索沙箱一样，它是运行时权限点，不是 prompt 里的一句嘱咐。
 *
 * 两处口径刻意不同（同一把尺子会各错一边）：
 * - **file：严格**。只认用户消息里 `[附件]` 说明块给出的绝对路径，逐字相等，不做前缀/目录匹配。
 *   凭空编路径的风险全在这一侧，这里必须卡死。
 * - **url：放宽一档**。用户贴的链接 ∪ 本轮工具真的搜到/抓到过的地址。「帮我搜一篇讲 X 的
 *   文章，找到就导入」是完全正当的路径，而那个 URL 提问时还不存在——只认用户给过的，等于
 *   用护栏把自己设计的功能封死。网页是公开物，风险性质与本地文件不同。
 *
 * 收集窗口**跨轮且只取 user 侧**，两条都是必须：
 * - 跨轮：prompt 教模型「用户只丢了个文件没说要干嘛，先问一句是导入还是读一读」，用户回答
 *   「导入」的那一轮自己是不带附件的。只看当轮 = 掐死自己设计的正常路径。
 * - 只取 user：模型那句反问极可能把文件名与路径复述一遍。若把 assistant 说过的话也算数，
 *   模型就能用两轮把一个伪造路径洗成合法来源——白名单等于没设。
 *
 * 纯函数、零 IO：输入是冻结问题与近期轮次原文，因此重放同一任务恒得同一份 grant。
 */

import { collectAttachmentPaths } from '../../chatAttachmentFormat';
import { canonicalizeUrl } from '../research/tools/canonicalUrl';
import type { AgentMemoryTurn } from './contextAssembly';

/** 本轮允许导入的来源全集。空 grant = 本轮没有任何可导入的东西 → 工具根本不下发 */
export interface ImportGrant {
  /** 用户附件给出的文件绝对路径（去重保序） */
  filePaths: string[];
  /** 用户消息里出现过的网页地址，已归一化（去重保序） */
  urls: string[];
}

export const EMPTY_IMPORT_GRANT: ImportGrant = { filePaths: [], urls: [] };

/**
 * 正文里的网页地址：一路吃到空白或**成句标点**为止。
 *
 * 两侧都得留余地，所以既不能「除了空格都算」，也不能限死 ASCII：
 * - 中文写作里句号后往往不跟空格（「详见 https://a.com/x。另外……」），不排除中文标点就会
 *   把半句话吞进 URL；
 * - 但中文维基这类链接的路径里**本来就有中文**（`/wiki/心流_(心理学)`，浏览器地址栏解码后
 *   复制出来即如此），限死 ASCII 就把它截断在 `/wiki`。
 * 两种错法的后果一样：白名单里存的是另一个字符串，用户明明给了链接却被判越界。
 */
const URL_PATTERN = /https?:\/\/[^\s<>"'，。、；：！？…—（）【】「」『』]+/g;
/** 句末标点不属于地址；括号另外处理（见 stripTrailing） */
const URL_TRAILING_PUNCT = /[.,;:!?'"]+$/;

/**
 * 剥掉尾随标点。括号要看配平：`https://xx/wiki/A_(消歧义)` 的右括号是地址的一部分，
 * 无脑剥掉就等于把一个合法来源改成了另一个字符串，模型原样抄来反而被判越界。
 */
function stripTrailing(raw: string): string {
  let url = raw.replace(URL_TRAILING_PUNCT, '');
  for (const [open, close] of [['(', ')'], ['[', ']']] as const) {
    while (url.endsWith(close)
      && url.split(close).length > url.split(open).length) {
      url = url.slice(0, -1).replace(URL_TRAILING_PUNCT, '');
    }
  }
  return url;
}

function urlsIn(text: string): string[] {
  const found: string[] = [];
  for (const match of text.matchAll(URL_PATTERN)) {
    const raw = stripTrailing(match[0]);
    if (!raw) continue;
    const url = canonicalizeUrl(raw);
    if (url && !found.includes(url)) found.push(url);
  }
  return found;
}

/**
 * 收集本轮的导入来源白名单。
 *
 * 输入里的 recentTurns 是**已按预算截断**的那份（与注入模型的上下文同一份）：窗口口径跟着
 * 上下文走，不另立一套——模型看得见的附件行，白名单就认得出；看不见的它也无从抄起。
 */
export function collectImportGrant(input: {
  /** 本轮问题原文（含附件说明块） */
  question: string;
  /** 近期轮次原文；assistant 侧一律忽略（见文件头） */
  recentTurns: readonly AgentMemoryTurn[];
}): ImportGrant {
  const userTexts: string[] = [
    ...input.recentTurns.filter(turn => turn.role === 'user').map(turn => turn.content),
    input.question,
  ];

  const filePaths: string[] = [];
  const urls: string[] = [];
  for (const text of userTexts) {
    for (const path of collectAttachmentPaths(text)) {
      if (!filePaths.includes(path)) filePaths.push(path);
    }
    for (const url of urlsIn(text)) {
      if (!urls.includes(url)) urls.push(url);
    }
  }
  return { filePaths, urls };
}

export function isImportGrantEmpty(grant: ImportGrant): boolean {
  return grant.filePaths.length === 0 && grant.urls.length === 0;
}

/**
 * 这条来源本轮允许导入吗。
 *
 * @param runUrls 本轮工具已经搜到/抓到过的地址（已归一化），只对 url 侧放行。
 */
export function isSourceAllowed(
  source: { kind: 'url' | 'file'; value: string },
  grant: ImportGrant,
  runUrls: readonly string[] = [],
): boolean {
  if (source.kind === 'file') return grant.filePaths.includes(source.value.trim());
  const url = canonicalizeUrl(source.value);
  return grant.urls.includes(url) || runUrls.includes(url);
}

/**
 * 被拒来源回灌给模型的说明。措辞学 scope_denied 的纪律：说清**是来源问题、不是工具坏了**，
 * 并给出下一步——含糊成「导入失败」会让模型要么放弃、要么换个写法再试一次。
 */
export function importDeniedLine(
  source: { kind: 'url' | 'file'; value: string },
  grant: ImportGrant,
): string {
  const allowed = source.kind === 'file'
    ? (grant.filePaths.length > 0
      ? `本轮用户给出的文件只有：${grant.filePaths.join('、')}`
      : '本轮用户没有给出任何附件')
    : (grant.urls.length > 0
      ? `本轮用户给出的链接只有：${grant.urls.join('、')}`
      : '本轮用户没有给出任何链接');
  return `${source.value}：import_denied——这不是用户在本次对话里给出的来源，未执行导入。`
    + `${allowed}。不要自己拼路径或凭记忆填地址；`
    + '如果用户想导入别的东西，请他把文件重新拖进对话、或把链接发一遍。';
}
