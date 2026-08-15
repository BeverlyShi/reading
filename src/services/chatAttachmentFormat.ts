/**
 * chatAttachmentFormat.ts — 对话消息里「附件说明块」的格式、拼装与解析（全应用唯一一份）
 *
 * 附件发送时被拼进用户消息正文（`[附件] 名字 (绝对路径)`，见 ChatPanel/attachments.ts 的取舍），
 * 于是这段格式有三个读者：
 *  1. UI —— 翻历史时消息只剩字符串，chip 得从正文还原；
 *  2. 模型 —— 它照着这一行抄文件路径填 import_to_bookshelf 的参数；
 *  3. agent 的导入来源白名单 —— agentV2/agent/importGrant.ts 靠它认出「用户到底给过哪些文件」。
 *
 * 三处各写一份正则，改了任一处另两处就静默失配（白名单认不出来 = 合法导入被拒）。所以格式
 * 只留这一份，放在 services 下供 UI 与服务层共用——服务层不能反向 import 组件目录。
 *
 * 纯字符串处理，零依赖、零 IO。
 */

/** 一条附件在正文里的最小形状（UI 侧的 ChatAttachment 是它的超集） */
export interface AttachmentRef {
  name: string;
  path: string;
}

/** 单行格式：`[附件] 名字 (路径)`。名字与路径都用贪婪匹配——路径里可以有空格与括号 */
const ATTACHMENT_LINE = /^\[附件\] (.+) \((.+)\)$/;

/**
 * 把附件拼成说明块，置于正文之前、与正文隔一个空行。例：
 *
 *   [附件] 深度工作.pdf (/Users/x/books/深度工作.pdf)
 *   [附件] 心流.epub (/Users/x/books/心流.epub)
 *   <空行>
 *   帮我导入这两本
 */
export function attachmentBlock(attachments: readonly AttachmentRef[]): string {
  return attachments.map(a => `[附件] ${a.name} (${a.path})`).join('\n');
}

/**
 * 把说明块从正文里拆回来（历史回放时消息只剩字符串，chip 得从这里长出来）。
 * 当轮消息优先用内存里的结构化 attachments，这条路只兜刷新/翻历史。
 *
 * 只认**开头连续**的那几行：这是「拆出正文」的语义，正文中间偶然出现的同形行不算说明块。
 * 要的是「这条消息提到过哪些附件」时用 collectAttachmentPaths，两者刻意不共用一套判据。
 */
export function splitAttachmentBlock(content: string): {
  body: string;
  attachments: AttachmentRef[];
} {
  const lines = content.split('\n');
  const attachments: AttachmentRef[] = [];
  let i = 0;
  for (; i < lines.length; i += 1) {
    const match = ATTACHMENT_LINE.exec(lines[i]);
    if (!match) break;
    attachments.push({ name: match[1], path: match[2] });
  }
  if (attachments.length === 0) return { body: content, attachments: [] };
  // 说明块与正文之间约定隔一个空行；没有正文时（只发附件）body 为空
  if (lines[i] === '') i += 1;
  return { body: lines.slice(i).join('\n'), attachments };
}

/**
 * 扫出正文里提到的**全部**附件路径（去重保序）。
 *
 * 与 splitAttachmentBlock 的「只认开头连续几行」不同，这里全文逐行扫：说明块的位置不是
 * 铁律（`[引用]` 前缀被 appEntry 剥掉之后，剩下的正文里说明块未必还在首行），而漏掉一行
 * 的后果是用户明明给了这个文件、导入却被白名单拒掉。宁可多认，不可漏认。
 */
export function collectAttachmentPaths(text: string): string[] {
  const paths: string[] = [];
  for (const line of text.split('\n')) {
    const match = ATTACHMENT_LINE.exec(line.trim());
    if (!match) continue;
    const path = match[2].trim();
    if (path && !paths.includes(path)) paths.push(path);
  }
  return paths;
}
