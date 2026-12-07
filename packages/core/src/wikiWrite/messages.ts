/**
 * 写入命令给调用方（界面提示、助手工具结果）的文字，中英两份。与界面 i18n 里 topics:fileOps / topics:errors /
 * topics:tree 的对应条目同一措辞（界面那边的建页、挪动、改名流程搬进服务后，这些文字由服务按界面语言给出）。
 */
export type WriteLang = 'zh' | 'en';

const MESSAGES = {
  pathExists: { zh: '「{path}」已经存在', en: '“{path}” already exists' },
  pageToInbox: { zh: '页面不能移到待整理', en: "Pages can't be moved to To sort" },
  intoItself: { zh: '不能把文件夹移到它自己里面', en: "A folder can't be moved into itself" },
  topicFolder: { zh: '「{name}」是主题，请用主题的改名和删除', en: '“{name}” is a topic. Rename or delete it as a topic' },
  sourceRename: { zh: '资料暂不支持改名', en: "Sources can't be renamed yet" },
  aliasHomeTopic: { zh: '资料本来就在这个主题', en: 'The source is already stored in this topic' },
  notFound: { zh: '找不到「{path}」', en: 'Couldn’t find “{path}”' },
  childFailed: { zh: '文件夹里有东西没删掉，文件夹保留', en: "Some items in the folder couldn't be deleted, so the folder was kept" },
  titleRule: { zh: '标题不能包含 / \\ : * ? " < > | ，也不能以 . 开头', en: 'Titles can\'t contain / \\ : * ? " < > | or start with .' },
  caseOnly: { zh: '暂不支持只改大小写', en: "Changing only letter case isn't supported yet" },
  pageNameTaken: { zh: '已有同名页面「{title}」', en: 'A page named “{title}” already exists' },
  topicNameTaken: { zh: '已有同名主题「{title}」', en: 'A topic named “{title}” already exists' },
  nameTaken: { zh: '这里已经有「{name}」了', en: '“{name}” already exists here' },
  reservedName: { zh: '这个名字留给规范文件了，换一个吧', en: 'This name is reserved for the wiki guide file. Choose another.' },
  createOutputFailed: { zh: '新建页面失败，请重试', en: "Couldn't create the page. Try again." },
  noBook: { zh: '书库里没有这份资料（{id}）', en: 'This source is not in the library ({id})' },
  conflict: {
    zh: '「{rel}」在你读到之后又被改过（可能是用户正在编辑），这次没有写入。请重新读取这一页再改。',
    en: '“{rel}” changed after you read it (the user may be editing it), so nothing was written. Read the page again before editing.',
  },
  notTopic: { zh: '「{rel}」不是主题', en: '“{rel}” is not a topic' },
  aiSourceWrite: {
    zh: '「{rel}」是原文快照（网页正文或转写稿），只读，这次没有写入。读后的内容请新建一篇总结写，正文里用 [[book:<书籍 id>]] 引用它。',
    en: '“{rel}” is a source snapshot (web article or transcript) and is read-only, so nothing was written. Write what you took from it in a new summary and cite it with [[book:<book id>]].',
  },
} as const satisfies Record<string, Record<WriteLang, string>>;

export type MessageKey = keyof typeof MESSAGES;

export function message(lang: WriteLang, key: MessageKey, vars: Record<string, string> = {}): string {
  return MESSAGES[key][lang].replace(/\{(\w+)\}/g, (all, name: string) => vars[name] ?? all);
}

/** 写入命令的预期内失败（名字不合规、撞名、找不到……）：文字直接给用户 / 模型看 */
export class WriteRuleError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WriteRuleError';
  }
}

export function fail(lang: WriteLang, key: MessageKey, vars?: Record<string, string>): never {
  throw new WriteRuleError(message(lang, key, vars));
}

/**
 * 盘上这一页是不是原文快照（新布局里页头 `type: source` 的网页正文 / 转写稿；老布局 `sources/` 下的是内容总结，不算）。
 * AI（内置助手、外部 Claude）改它由服务拒绝（R2，规范 r:08）。只看页头，不解析整页
 */
export function isSourceSnapshotText(rel: string, text: string | null): boolean {
  if (text === null || rel.startsWith('sources/') || !rel.toLowerCase().endsWith('.md')) return false;
  const head = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text.replace(/^\uFEFF/, ''));
  return !!head && /^type:[ \t]*["']?source["']?[ \t]*$/m.test(head[1]);
}
