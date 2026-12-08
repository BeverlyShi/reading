/**
 * agent.ts — 内置助手对外的纯类型：界面事件、问卷、页面卡片、子进程消息约定。
 *
 * 放在 core 是因为三方都要认：助手子进程（packages/agent）、Electron 主进程（packages/desktop）、
 * 界面（src/）。这里只有类型和常量，不带任何运行时依赖。
 */

import type { ResultBinding } from './assessment.js';

export type PageChangeAction = 'create' | 'edit' | 'delete';

export interface PageChange {
  action: PageChangeAction;
  /** wiki 根目录下的相对路径，界面用它打开页面 */
  path: string;
  title: string;
  /** 页面类型：总结 / 概念 / 实体 / 速递 / 主题 */
  kind?: string;
  /** 改了哪儿：界面打开页面后滚到这段文字并高亮（整页重写、改模块时没有） */
  anchor?: string;
}

export interface AskQuestion {
  question: string;
  /** 给几个选项；用户也可以不选、自己写 */
  options?: string[];
  /** 可以多选 */
  multiple?: boolean;
}

/** 每题一个答案：单选/自己写是字符串，多选是数组；null = 用户跳过了这题 */
export type AskAnswer = string | string[] | null;

export type WenjiErrorKind = 'missing_key' | 'invalid_key' | 'quota' | 'network' | 'other';

export type WenjiEvent =
  /** 回复逐字出现 */
  | { type: 'text'; delta: string }
  /** 可折叠的「思考」 */
  | { type: 'thinking'; delta: string }
  /** 活动行：「正在查订阅…」 */
  | { type: 'tool_start'; id: string; tool: string; args: Record<string, unknown> }
  /** 活动行下面的一行小字：命令正在输出的最新一行（比如下载进度） */
  | { type: 'tool_progress'; id: string; line: string }
  /** 活动行：完成或报错 */
  | { type: 'tool_end'; id: string; tool: string; ok: boolean; error?: string }
  /** 回复末尾的页面卡片（建了或改了一页；删除不出卡） */
  | { type: 'page_change'; change: PageChange }
  /**
   * 执行命令前的确认条；allowAll = 可以选「本次对话都允许」（命令套了沙箱）。
   * note：不是命令的确认（如扫描版 PDF 识字）给用户看的说明，有它时界面显示它而不是 command
   */
  | { type: 'confirm_request'; id: string; command: string; allowAll?: boolean; note?: string }
  /** 问卷卡 */
  | { type: 'question'; id: string; questions: AskQuestion[] }
  /** 「正在整理较早内容…」 */
  | { type: 'compaction_start' }
  /** 分隔线「较早内容已整理」 */
  | { type: 'compaction_end'; ok: boolean; error?: string }
  /** 一行小字「正在重试」 */
  | { type: 'retry'; attempt: number; maxAttempts: number; error: string }
  /** 缺 key / key 无效出「填 key」卡，其余出报错行 */
  | { type: 'error'; kind: WenjiErrorKind; message: string }
  /**
   * 绑定了结果去处的对话里，助手用 submit_result 交回了一份（已校验的）结果；界面按 binding 写进主题数据。
   * 同一会话可以交多次（改判），以最后一次为准。session：会话文件
   */
  | { type: 'result'; binding: ResultBinding; value: unknown; session: string | null }
  /**
   * Pi 不会再自动继续：停止按钮变回发送。checkpoint = 这一轮的检查点（W3，app 里有服务时）：改了文件才有，
   * 界面在这一轮末尾出「撤销这一轮」（checkpoints.undo）
   */
  | { type: 'done'; aborted: boolean; tokens: number; cost: number; checkpoint?: { id: string; files: string[] } };

export const AGENT_MODEL_IDS = ['deepseek-flash', 'deepseek-v4-pro'] as const;
export type AgentModelId = (typeof AGENT_MODEL_IDS)[number];

// ── 附件 ──────────────────────────────────────────────────────────────────
//
// 规则只有一条：当前模型读不了的，一开始就不让加。图片直接给模型看（只有 V4.1 Flash 能看）；PDF / EPUB 先转成
// 文字、文本类原样，助手用 read 读；音视频、Office 两个模型都读不了。附件存在 app 数据目录 agent/attachments/<id>/，
// 不进资料库也不进 wiki，删对话时一起删。

export type AgentAttachmentKind = 'image' | 'pdf' | 'epub' | 'text' | 'video' | 'audio' | 'office' | 'other';

export interface AgentAttachment {
  /** 目录名（uuid） */
  id: string;
  kind: AgentAttachmentKind;
  name: string;
  /** 原文件字节数（图片缩小前） */
  size: number;
  /** 存好的文件（图片是缩小后的那份） */
  path: string;
  mime?: string;
  /** PDF / EPUB 转出来的文字 */
  textPath?: string;
}

/** app 数据目录下放附件的子目录 */
export const AGENT_ATTACHMENTS_SUBDIR = ['agent', 'attachments'] as const;
export const AGENT_MAX_ATTACHMENTS = 9;
/** 图片发送前会缩小，只拦特别夸张的 */
export const AGENT_IMAGE_MAX_BYTES = 50 * 1024 * 1024;
export const AGENT_FILE_MAX_BYTES = 200 * 1024 * 1024;

const KIND_EXTS: Array<[AgentAttachmentKind, string[]]> = [
  ['image', ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'heic', 'heif']],
  ['pdf', ['pdf']],
  ['epub', ['epub']],
  ['text', ['txt', 'md', 'markdown', 'csv', 'tsv', 'json', 'jsonl', 'html', 'htm', 'xml', 'yaml', 'yml', 'toml', 'tex', 'srt', 'vtt', 'log',
    'js', 'mjs', 'ts', 'tsx', 'jsx', 'py', 'rb', 'go', 'rs', 'java', 'kt', 'swift', 'c', 'h', 'cpp', 'hpp', 'cs', 'php', 'sh', 'sql', 'css', 'r', 'ipynb']],
  ['video', ['mp4', 'mov', 'webm', 'mkv', 'avi', 'm4v', 'flv', 'wmv']],
  ['audio', ['mp3', 'm4a', 'wav', 'aac', 'flac', 'ogg', 'opus', 'amr']],
  ['office', ['doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'key', 'pages', 'numbers', 'rtf', 'odt']],
];

export function attachmentKind(name: string, mime?: string): AgentAttachmentKind {
  const ext = name.includes('.') ? name.split('.').pop()!.toLowerCase() : '';
  for (const [kind, exts] of KIND_EXTS) if (exts.includes(ext)) return kind;
  if (mime === 'application/pdf') return 'pdf';
  if (mime === 'application/epub+zip') return 'epub';
  if (mime?.startsWith('image/')) return 'image';
  if (mime?.startsWith('video/')) return 'video';
  if (mime?.startsWith('audio/')) return 'audio';
  if (mime?.startsWith('text/')) return 'text';
  return 'other';
}

export function attachmentExtensions(kind: AgentAttachmentKind): string[] {
  return KIND_EXTS.find(([k]) => k === kind)?.[1] ?? [];
}

/** 各模型能读的附件（V4 Pro 只认文字，见 Pi 模型目录里的 input） */
export const AGENT_MODEL_READS: Record<AgentModelId, AgentAttachmentKind[]> = {
  'deepseek-flash': ['image', 'pdf', 'epub', 'text'],
  'deepseek-v4-pro': ['pdf', 'epub', 'text'],
};

export function modelCanRead(model: AgentModelId, kind: AgentAttachmentKind): boolean {
  return AGENT_MODEL_READS[model].includes(kind);
}

// 发给模型的那句话末尾带一段附件说明；回放历史、起会话标题时再拆掉。
// 带图时 Pi 还会在整句后面追加给模型看的图片说明（缩放提示等），所以说明段之后的内容也一并不显示
const BLOCK_RE = /\n*<attachments>\n([\s\S]*?)\n<\/attachments>[\s\S]*$/;

export function formatAttachmentBlock(atts: AgentAttachment[], lang: 'zh' | 'en' = 'zh'): string {
  if (atts.length === 0) return '';
  const note = lang === 'en'
    ? 'The user attached these files to this message (they are not in the wiki). Images are shown to you directly; read the others with read (path, or textPath for PDF/EPUB converted to text), using offset/limit for long files.'
    : '用户这条消息附了这些文件（只在这次对话里用，不在 wiki 里）。图片已经直接给你看了；其他的用 read 读（PDF / EPUB 读 textPath，是转好的文字），长的用 offset/limit 分段读。';
  const rows = atts.map(a => ({ id: a.id, kind: a.kind, name: a.name, size: a.size, ...(a.kind === 'image' ? {} : { path: a.path }), ...(a.textPath ? { textPath: a.textPath } : {}) }));
  return `\n\n<attachments>\n${note}\n${JSON.stringify(rows)}\n</attachments>`;
}

export function splitAttachmentBlock(text: string): { text: string; attachments: Array<Omit<AgentAttachment, 'path'> & { path?: string }> } {
  const m = BLOCK_RE.exec(text);
  if (!m) return { text, attachments: [] };
  const json = m[1].split('\n').pop() ?? '';
  let attachments: Array<Omit<AgentAttachment, 'path'> & { path?: string }> = [];
  try {
    const parsed = JSON.parse(json);
    if (Array.isArray(parsed)) attachments = parsed;
  } catch {
    // 说明段被改坏了：只把它从正文里拿掉
  }
  return { text: text.slice(0, m.index).trimEnd(), attachments };
}

// ── 引用（AI 伴读）──────────────────────────────────────────────────────────
//
// 用户在文档 / 阅读器里划选一段、点「AI 伴读」：那段原文连同出处跟着这一句发给模型。出处带上能原样填回工具的
// 路径或短 ID，模型要上下文、要改那一页时自己去读。界面上只显示原文那一行，出处不显示。

export type AgentQuoteSource =
  /** wiki 页面 / 文档：path 是 wiki 里的相对路径，助手 read 读、edit 改 */
  | { kind: 'page'; title: string; path: string }
  /** 原文：path 是原文文件在 wiki 里的相对路径（没落盘的资料没有），助手 read 读（PDF、EPUB 自动换成文字版） */
  | { kind: 'book'; title: string; short_id: string; path?: string }
  /** 订阅文章：short_id 可填回 check_feeds 的 read（item） */
  | { kind: 'feed_item'; title: string; short_id: string };

export interface AgentQuote {
  text: string;
  /** 原文超过 AGENT_QUOTE_MAX，只带了前面那些 */
  truncated?: boolean;
  source: AgentQuoteSource;
}

/** 一次最多带这么多字：再长就是整篇了，整篇让模型自己去读 */
export const AGENT_QUOTE_MAX = 4000;

/** 选中的文字 → 引用（按码点截，不把一个字劈成半个）；空的返回 null */
export function makeQuote(text: string, source: AgentQuoteSource): AgentQuote | null {
  const trimmed = text.replace(/\u00a0/g, ' ').trim();
  if (!trimmed) return null;
  const chars = Array.from(trimmed);
  return chars.length > AGENT_QUOTE_MAX
    ? { text: chars.slice(0, AGENT_QUOTE_MAX).join(''), truncated: true, source }
    : { text: trimmed, source };
}

const QUOTE_RE = /\n*<quote>\n([\s\S]*?)\n<\/quote>/;

export function formatQuoteBlock(quote: AgentQuote | null | undefined, lang: 'zh' | 'en' = 'zh'): string {
  if (!quote) return '';
  // 只有内置助手用这段：出处指向它真有的工具（read / edit / check_feeds），不提外部 Claude 的 browse_topics、edit_page
  const src = quote.source;
  const where = src.kind === 'page'
    ? (lang === 'en' ? 'path is the page in the wiki; read it with read, change it with edit' : 'path 是 wiki 里这一页，用 read 读、用 edit 改')
    : src.kind === 'book'
      ? (src.path
        ? (lang === 'en' ? 'path is the source file in the wiki; read it with read (PDF and EPUB come back as text)' : 'path 是 wiki 里的原文文件，用 read 读（PDF、EPUB 会换成文字版）')
        : (lang === 'en' ? 'the source has no file in the wiki, so its full text cannot be read; work from the selection' : '这份原文在 wiki 里没有文件，读不到全文，以选中的这段为准'))
      : (lang === 'en' ? 'short_id can go into check_feeds read (item)' : 'short_id 可填进 check_feeds 的 read（item）');
  const note = lang === 'en'
    ? `The user selected this passage and is asking about it; their message above is about this text. Source: ${where}. `
      + 'Read the source for more context when needed. To rewrite it in a page, read that page first and find the matching markdown (the selection is rendered text, formatting marks may differ).'
      + (quote.truncated ? ' The selection was longer; only the first part is included.' : '')
    : `用户选中了下面这段，这句话针对的就是它。出处：${where}。需要上下文就去读出处；要在页面里改写这段，先读那一页、找到对应的 Markdown 原文再改（选中的是排版后的文字，加粗、链接等符号对不上）。`
      + (quote.truncated ? '选中的内容更长，这里只带了前面一部分。' : '');
  return `\n\n<quote>\n${note}\n${JSON.stringify({ text: quote.text, ...(quote.truncated ? { truncated: true } : {}), source: quote.source })}\n</quote>`;
}

/** 从发给模型的那句话里拿出引用段（回放、起标题时用）；没有就原样返回 */
export function splitQuoteBlock(text: string): { text: string; quote?: AgentQuote } {
  const m = QUOTE_RE.exec(text);
  if (!m) return { text };
  const rest = (text.slice(0, m.index) + text.slice(m.index + m[0].length)).trimEnd();
  try {
    const parsed = JSON.parse(m[1].split('\n').pop() ?? '') as AgentQuote;
    if (parsed && typeof parsed.text === 'string' && parsed.source) return { text: rest, quote: parsed };
  } catch {
    // 说明段被改坏了：只把它从正文里拿掉
  }
  return { text: rest };
}

// ── 附带上下文（模块打开的对话）──────────────────────────────────────────────
//
// 模块打开助手对话时（assistant.chat）可以附一份 JSON：比如第 2 单元的题目和用户的回答。整份跟着这一句发给模型，
// 界面上只显示一行「附带：<label>」。回放、起标题时拆掉。

export interface AgentContext {
  /** 给人看的一行说明，如「第 2 单元的题目和回答」 */
  label: string;
  /** 任意 JSON */
  data: unknown;
}

/** 附带上下文序列化后最多这么多字节 */
export const AGENT_CONTEXT_MAX_BYTES = 64 * 1024;
export const AGENT_CONTEXT_LABEL_MAX = 80;

const CONTEXT_RE = /\n*<context>\n([\s\S]*?)\n<\/context>/;

export function formatContextBlock(context: AgentContext | null | undefined, lang: 'zh' | 'en' = 'zh'): string {
  if (!context) return '';
  const note = lang === 'en'
    ? 'The page the user is on attached this data to the message (JSON below, in "data"). Use it directly instead of looking it up again.'
    : '用户所在的页面给这句话附带了下面这份数据（JSON 里的 data），直接用，不用再去查。';
  return `\n\n<context>\n${note}\n${JSON.stringify({ label: context.label, data: context.data })}\n</context>`;
}

/** 从发给模型的那句话里拿出附带上下文的说明行；没有就原样返回 */
export function splitContextBlock(text: string): { text: string; context?: { label: string } } {
  const m = CONTEXT_RE.exec(text);
  if (!m) return { text };
  const rest = (text.slice(0, m.index) + text.slice(m.index + m[0].length)).trimEnd();
  try {
    const parsed = JSON.parse(m[1].split('\n').pop() ?? '') as { label?: unknown };
    if (typeof parsed.label === 'string') return { text: rest, context: { label: parsed.label } };
  } catch {
    // 说明段被改坏了：只把它从正文里拿掉
  }
  return { text: rest };
}

// ── 技能（输入框开头 /技能词）──────────────────────────────────────────────────
//
// 界面把开头的技能词换成 `/skill:<名字>` 发出去，Pi 展开成整段技能说明 + 用户那句（见 Pi 的 parseSkillBlock）。
// 回放、起标题时再拆回「哪个技能 + 用户自己写的话」，技能全文不显示。

const SKILL_RE = /^<skill name="([^"]+)" location="([^"]+)">\n([\s\S]*?)\n<\/skill>(?:\n\n([\s\S]+))?$/;

/** 从 Pi 展开后的那句话里拿出技能名和用户的话；不是技能段就原样返回 */
export function splitSkillBlock(text: string): { skill: string | null; text: string } {
  const m = SKILL_RE.exec(text);
  if (!m) return { skill: null, text };
  return { skill: m[1], text: (m[4] ?? '').trim() };
}

// ── 打开老会话时回放给界面的记录 ───────────────────────────────────────────

export type AgentHistoryItem =
  /** images：data: 地址（会话里存的是缩小后的图）；files：图片以外的附件 */
  /** skill：这句点名用了哪个技能（技能 id），text 只是用户自己写的话 */
  /** context：模块附带的上下文，回放只有说明行 */
  | { kind: 'user'; text: string; skill?: string; images?: string[]; files?: AgentAttachment[]; quote?: AgentQuote; context?: { label: string } }
  | { kind: 'assistant'; text: string; thinking?: string }
  | { kind: 'tool'; id: string; tool: string; args: Record<string, unknown>; ok: boolean; error?: string }
  | { kind: 'page'; change: PageChange }
  | { kind: 'compaction' };

export interface AgentSessionInfo {
  path: string;
  title: string;
  /** 毫秒时间戳 */
  modified: number;
}

// ── Electron 主进程 ↔ 助手子进程 ──────────────────────────────────────────

export interface AgentStartOptions {
  /** 新对话，或打开某个会话文件 */
  session: 'new' | { open: string };
  model: AgentModelId;
  apiKey?: string;
  /**
   * 主进程从钥匙串读好的 Key（provider → key，如 deepseek、siliconflow）。子进程不自己读钥匙串，
   * 只用这一份，缺的按「未配置」处理
   */
  keys?: Record<string, string>;
  allowBash: boolean;
  /**
   * 新对话的结果去处（只对 session: 'new' 有效）：会话带上 submit_result，结果经 result 事件交给界面。
   * 记进会话文件，之后打开这段对话自动恢复
   */
  bind?: ResultBinding;
}

/**
 * 后台任务（模块请助手做事，学习路线批 2）：独立会话、只读，结果用 submit_result 交回。
 * 和聊天的会话互不影响：关掉、切换聊天不会打断任务
 */
export interface AgentTaskOptions {
  /** 任务号（界面生成）：同一个号同时只能有一个任务 */
  id: string;
  /** 要助手做的事 */
  task: string;
  /** 交给助手的数据（任意 JSON） */
  input?: unknown;
  /** 模块所在的主题目录（相对 wiki 根）；不在主题里为 null */
  topic: string | null;
  model?: AgentModelId;
  /** 提示词与错误文案的语言；默认读 app 设置 */
  lang?: 'zh' | 'en';
  apiKey?: string;
  /** 同 AgentStartOptions.keys */
  keys?: Record<string, string>;
  /** 结果去处与格式；不给按任意 JSON（kind: 'json'） */
  bind?: ResultBinding;
  /** 按哪个技能做（AGENT_TASK_SKILLS 里的）：宿主把技能正文拼进任务说明，任务不用自己去找技能 */
  skill?: AgentTaskSkill;
}

/** 后台任务能点名的技能（白名单） */
export const AGENT_TASK_SKILLS = ['unit-assessment'] as const;
export type AgentTaskSkill = (typeof AGENT_TASK_SKILLS)[number];

export function isAgentTaskSkill(value: unknown): value is AgentTaskSkill {
  return typeof value === 'string' && (AGENT_TASK_SKILLS as readonly string[]).includes(value);
}

/** task 的回复：任务失败也是正常回复（ok: false），不走请求失败 */
export type AgentTaskResult = { ok: true; value: unknown } | { ok: false; error: string };

/**
 * 界面上发生、模型自己看不到、但接着聊要知道的事（只记进会话，不触发回答，下一轮随历史发给模型）。
 * undo：用户点了「撤销这一轮」（redo = 撤销那次撤销，改动回来了）；restored = 真恢复了的文件，conflicts = 没能恢复的
 */
export type AgentNote = { kind: 'undo'; redo: boolean; restored: string[]; conflicts: string[] };

export type AgentHostRequest =
  | { op: 'start'; options: AgentStartOptions }
  | { op: 'send'; text: string; attachments?: AgentAttachment[]; quote?: AgentQuote; context?: AgentContext }
  | { op: 'stop' }
  | { op: 'answer'; id: string; value: boolean | 'session' | AskAnswer[] | null }
  | { op: 'setModel'; model: AgentModelId }
  /** 记一条界面上发生的事给模型（见 AgentNote） */
  | { op: 'note'; note: AgentNote }
  | { op: 'close' }
  | { op: 'list' }
  | { op: 'rename'; path: string; name: string }
  | { op: 'delete'; path: string }
  /** 跑完才回复 AgentTaskResult */
  | { op: 'task'; options: AgentTaskOptions }
  /** 取消排队中或运行中的任务；那个任务回复 ok: false */
  | { op: 'cancelTask'; id: string };

/** start 的回复 */
export interface AgentStarted {
  sessionPath: string | null;
  model: AgentModelId;
  history: AgentHistoryItem[];
}

export type AgentHostMessage =
  | { type: 'ready' }
  | { type: 'reply'; reqId: number; ok: true; result: unknown }
  | { type: 'reply'; reqId: number; ok: false; error: string; code?: string }
  | { type: 'event'; event: WenjiEvent };

const ATTACHMENT_ID_RE = /"id":"([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})"/g;

/**
 * 会话文件（JSONL 原文）里用到的附件 id。附件说明是一行 JSON，又被 Pi 转义一层存进会话，所以 \" 和 " 都认。
 * 会混进别的 uuid 形状的 id 也没关系：删会话时只删附件目录下的同名目录，清理时多留一个而已。
 */
export function attachmentIdsIn(raw: string): Set<string> {
  return new Set([...raw.replace(/\\"/g, '"').matchAll(ATTACHMENT_ID_RE)].map(m => m[1]));
}
