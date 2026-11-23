/**
 * tools/types.ts — 工具语义层的入参出参与执行依赖（从 src/services/mcpBridgeService.ts 搬）。
 *
 * 这里的取数类型刻意只声明**工具真正读到的那几个字段**，不照抄 app 内的 Book /
 * NormalizedSearchResult：core 不该认识前端的领域模型，而前端那几个类型是这几个的超集，
 * 结构化类型让 productionMcpToolDeps 原样满足本接口，无需任何适配代码。
 */

/** 参数不合法 / 前提不满足：回执走 ok:false，由 Claude 自己改参数重试，不是运行时故障 */
export class McpToolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'McpToolError';
  }
}

/** 书目：browse_library 的出参与 search_library 的取值域，只用得上这几个字段 */
export interface McpBook {
  id: string;
  title: string;
  author?: string;
  /** 'epub' | 'pdf' | 'article' | 'transcript' …（core 不枚举，出参原样透出） */
  format: string;
  sourceUrl?: string;
  createdAt?: number;
  topicId?: string | null;
  /**
   * 资料在 wiki 根下的位置（books.rel_path）：图片、PDF 这类二进制就是文件本身，网页、转写稿是生成的 .md，
   * 照片集是一个文件夹。老布局与没落盘的资料没有。browse_topics 按路径找文件、列文件夹都靠它
   */
  relPath?: string | null;
  /** 只对 format === 'transcript' 有意义：转写句已落库 = 转写完成（同书架卡片的口径） */
  transcriptReady?: boolean;
  /**
   * 只对 format === 'transcript' 有意义：app 里这一份此刻的转写任务状态（getTranscribeState 现取后由工具填上，
   * 取数侧不填）。缺席按 idle——没在跑、也没失败过。
   */
  transcribeState?: McpTranscribeState;
}

/** 一份音视频的转写任务状态：没在跑 / 正在跑 / 上次失败了（已转写看 McpBook.transcriptReady） */
export type McpTranscribeState = 'idle' | 'transcribing' | 'failed';

/** 一句转写（transcript_segments 一行）：speakerId 是识别结果原样（从 0 起），没开说话人分离为 null */
export interface McpTranscriptSegment {
  startMs: number;
  endMs: number;
  /** 整理过的文字（clean_text）优先，没有用识别原文 */
  text: string;
  speakerId: number | null;
}

/** startTranscription 的结局：开跑了（知道时长就带上），或为什么没开跑 */
export type McpStartTranscriptionResult =
  | { started: true; durationMs?: number; truncation?: { declaredMs: number; actualMs: number } }
  | { started: false; reason: 'missing_key' | 'not_media' | 'not_found' | 'already_running' };

/**
 * 旧分组：SQLite `topics` 表那一行（books.topic_id 指向它）。
 * **不是主题的真源**——主题书架合并之后主题是 questions/ 下的主题文件（McpWikiPage 的 question 页），
 * 这张表只在 app 没开、读不到 wiki 页面时兜底列个清单，以及给归属同步写一份。
 */
export interface McpTopic {
  id: string;
  name: string;
  summary?: string;
  /** 'ai' = AI 按正文自动聚出来的，'user' = 用户手动建的（AI 永不覆盖，见 v21 迁移） */
  source: 'ai' | 'user';
}

/**
 * 一本书的索引进度（mm_book_status 的两列，原样透出不翻译）。
 * 翻成人话的那一步在 indexState()——两侧宿主取数口径一致，翻译只写一遍。
 */
export interface McpBookIndexStatus {
  bookId: string;
  /** mm_book_status.embedding_status：'pending' | 'done' | 'partial' | 'skipped'（列是自由文本，不枚举） */
  embeddingStatus: string;
  /** mm_book_status.phase1_done：分块是否跑完（没分块就没有向量可搜） */
  chunked: boolean;
}

/** 一个段落块（paragraph_chunks 一行 + JOIN 来的章节标题），read_source_context 的取值域 */
export interface McpChunk {
  id: string;
  bookId: string;
  chapterChunkId: string;
  seq: number;
  text: string;
  chapterTitle?: string;
}

/** 一条检索命中（NormalizedSearchResult 的子集，只取工具出参要用的字段） */
export interface McpSearchResult {
  snippet: string;
  /** 没有可定位 CFI 的命中不能当出处引用（同 agent 侧 citable 的口径） */
  citable: boolean;
  book?: {
    bookRef: string;
    bookTitle: string;
    chapterTitle?: string;
    /**
     * 命中的 paragraph_chunks.id。**必填**：出参里原样透出，read_source_context 只认它。
     * 曾经是可选的，无头侧的 searchBooks 漏填也没人发现（工具层用 `?:` 把字段静默省掉了），
     * 结果 MCP 每条命中都没有 chunk_id、上下文接力整条断掉。可选性就是这个 bug 的藏身处。
     */
    chunkId: string;
  };
}

/** 跨书检索入参（BookSearchInput 的子集，形状与 agentV2 的 SearchAction 对齐） */
export interface McpSearchInput {
  action: {
    actionId: string;
    questionId: string;
    source: 'book';
    query: string;
    targetRefs: string[];
  };
  searchableBookIds: string[];
  bookTitles: Map<string, string>;
}

/** 条目的一生（同前端 feed/types.ts 的 FeedItemStatus，core 只是把取值抄过来） */
export type McpFeedItemStatus = 'unseen' | 'seen' | 'saved' | 'ignored' | 'archived';

/** 一个已关注的订阅源（feeds 表的子集，check_feeds / manage_feeds 用得上的那几列） */
export interface McpFeed {
  id: string;
  title: string;
  /** feed 地址：已关注判重、「是不是内置目录里的源」都按它比 */
  url: string;
  siteUrl?: string | null;
  intervalMin?: number;
  enabled?: boolean;
  lastFetchedAt?: number | null;
  lastError?: string | null;
  failCount?: number;
  /** 所属分类（feeds.folder_id → feed_folders.id）；null / 缺席 = 未分类 */
  folderId?: string | null;
}

/**
 * 一个订阅分类（feed_folders 表一行）。界面上叫「分类」，表名沿用文件夹时代的 feed_folders。
 * 名字不唯一（同名由用户自己分辨），工具按名字认分类时同名的几个当成一个。
 */
export interface McpFeedFolder {
  id: string;
  name: string;
  /** 侧栏顺序（feed_folders.sort_order），升序 */
  position: number;
}

/** 一条订阅条目（feed_items 表的子集） */
export interface McpFeedItem {
  id: string;
  feedId: string;
  title: string;
  link?: string | null;
  summary?: string | null;
  /** feed 自带或事后抓回来的全文 HTML；空 = 第 3 档要现抓一次 */
  contentHtml?: string | null;
  publishedAt?: number | null;
  fetchedAt: number;
  status: McpFeedItemStatus;
  /** 已收录的条目指向 books.id */
  savedBookId?: string | null;
}

/**
 * 条目流的筛选条件。**筛选由取数侧做完**（无头侧一条 SQL，app 侧在 feedRepo 的结果上筛），
 * 时间窗按拉到本机的时间（fetched_at）比，与速递的素材窗口同一把尺子；按到达时间倒序。
 */
export interface McpFeedItemQuery {
  feedId?: string;
  /** 只看这几个源（check_feeds 按分类筛）；空数组 = 一条都不要 */
  feedIds?: string[];
  /** 不传 = 不限状态（含已归档） */
  statuses?: McpFeedItemStatus[];
  /** 时间窗，毫秒时间戳，两端都含 */
  since?: number;
  until?: number;
  /** 关键词：标题与摘要的子串，大小写不敏感 */
  query?: string;
  limit?: number;
}

/** 一个源的更新计数（check_feeds 第 1 档的概览，聚合在库里做，不把条目流拖回来） */
export interface McpFeedUpdateCount {
  feedId: string;
  /** 还没看的条数 */
  unseen: number;
  /**
   * 今天的条数：按「发布时间，没有就用到达时间」落在今天自然日里算，全部状态都数——
   * 与 check_feeds(period=today) 的清单同一口径，概览说「今天 N 条」按 today 查出来就是 N 条
   */
  today: number;
}

/**
 * 一份信息速递的页头（wiki 根下 `digests/YYYY-MM-DD.md` 的 frontmatter，契约见 digest.ts）。
 * 时间在文件里是 ISO 字符串，这里解析成毫秒；读不出来的记 null。
 */
export interface McpDigestMeta {
  /** 这份速递属于哪一天（本机时区的自然日，YYYY-MM-DD） */
  date: string;
  windowStart: number | null;
  /** 这份速递的「数据截至」：下一份的窗口从这里接 */
  windowEnd: number | null;
  generatedAt: number | null;
  /** 'claude-scheduled' | 'manual' | 将来的 'builtin'（core 不枚举） */
  generator: string | null;
  /** 用户在 app 里改过这一天的速递：MCP 不再覆盖 */
  editedByUser: boolean;
}

/** 一份速递：日期 + 只读出来的页头（正文要时再 readDigest 单取） */
export interface McpDigestEntry {
  date: string;
  meta: McpDigestMeta;
}

/** 一篇总结与它属于的研究主题（新布局 = 所在主题文件夹；老布局 `输出/` 下读页头 topic，已去掉 [[ ]]） */
export interface McpTopicSummary {
  title: string;
  topics: string[];
}

/** 内置精选目录里的一个源（manage_feeds 的 directory 档） */
export interface McpDirectoryFeed {
  /** 所属分类的标题，用于分组返回 */
  category: string;
  title: string;
  url: string;
  desc: string;
}

/** wiki 页面的六类（同前端 WikiPageType，core 只是把取值抄过来） */
export type McpWikiPageType = 'question' | 'source' | 'excerpt' | 'concept' | 'entity' | 'output';

/**
 * 一张 wiki 页面的索引行（前端 WikiPage 的子集）。**刻意只声明工具读得到的那几个字段**：
 * core 不认识前端的 WikiIndex / WikiPage，那两个类型是这个的超集，结构化类型让
 * productionMcpToolDeps 原样满足本接口（只有 mtimeMs → updatedAt 要改个名）。
 *
 * 正文不在这里：整库正文拖进内存没必要，要读哪页再 readWikiPage 单取。
 */
export interface McpWikiPage {
  /** 相对 wiki 根的路径，readWikiPage 认它 */
  rel: string;
  type: McpWikiPageType;
  /** 文件名去扩展名——主题名、页面标题都是它 */
  title: string;
  /** 只对 question 有意义：'未解答' | '部分回答' | '已回答'，对外文案另做映射 */
  status?: string;
  /** 总结页 / 摘录挂在哪份原文上 */
  bookId?: string | null;
  /**
   * 主题：页头 book_ids；概念 / 实体：正文里引用到的原书 id（`[[book:…]]` / 引用块，页头 book_ids 已退役），
   * 引用不算归属——概念 / 实体属于哪个主题看 topicNames
   */
  bookIds?: string[];
  /**
   * 只对 question 有意义：这个主题名下的资料 = 页头 book_ids（单一归属，正文 `[[book:…]]` 只是引用、不算），
   * 只留书库里还在的书。**由 app 侧算好传进来**（topicStats.topicMaterialBookIds）。
   * 主题的资料归属一律读它，不读 books.topic_id。
   */
  materialBookIds?: string[];
  /**
   * 只对 output / concept / entity 有意义：这篇属于哪个主题（单一归属，正常恰好一个），已解析成主题名。
   * 同样由 app 侧算好（topicStats.pageTopicRels）：只看页头 topic，正文链接不算归属。
   */
  topicNames?: string[];
  /** 文件修改时间（毫秒），前端取自列树 */
  updatedAt?: number | null;
}

/** wiki 目录里的一项（core 的 wikiListDir）：文件的 size 是字节数，文件夹的 size 是它里面有几项 */
export interface McpWikiEntry {
  /** 相对 wiki 根的路径，正斜杠 */
  rel: string;
  isDir: boolean;
  size: number | null;
  mtimeMs: number | null;
}

/** 一个替身：主题文件夹里的 `<名字> 引用.md`（页头 type: source-ref），指向存放在别的主题里的一份资料 */
export interface McpAlias {
  rel: string;
  bookId: string;
}

/** 一条待导入的来源：网页地址、本机文件或文件夹路径、订阅条目（value 是条目的完整 id） */
export interface McpImportSource {
  kind: 'url' | 'file' | 'feed';
  value: string;
}

/**
 * 一条来源导入进目标文件夹的结局（manage_files import）。去重由 app 按界面那一套做（bookRefs.classifyDuplicate）：
 * 目标主题里已经有 → skipped；还在待整理 → 挪进目标（imported、movedFromInbox）；在别的主题 → 在目标放替身（aliased）。
 * 本机文件夹展开成逐个文件，每个文件一行，source 都是那个文件夹。
 */
export interface McpPlacedImport {
  /** 来自哪一条来源（McpImportSource.value） */
  source: string;
  /** 文件夹展开出来的那个文件（绝对路径）；单条来源没有 */
  file?: string;
  status: 'imported' | 'skipped' | 'aliased' | 'transcribing' | 'background' | 'failed';
  title: string;
  bookId?: string;
  /** imported / transcribing / skipped：资料所在的位置；aliased：新放的替身 */
  rel?: string;
  /** imported：库里本来就有、原在待整理，这次挪了过来 */
  movedFromInbox?: boolean;
  /** skipped / aliased：已有的那份存放在哪个主题 */
  existingTopic?: string;
  reason?: string;
}

/** manage_files 操作的一项（同 app 的 topicFileOps.FileEntry）：rel 是相对 wiki 根的位置 */
export interface McpFileEntry {
  kind: 'book' | 'page' | 'folder' | 'alias';
  rel: string;
  bookId?: string;
}

/** 挪一项的结局（同 topicFileOps.MoveResult）：alias_removed = 替身挪进了资料本身所在的主题，替身删掉 */
export interface McpMoveOutcome {
  rel: string;
  status: 'moved' | 'unchanged' | 'alias_removed' | 'failed';
  to?: string;
  reason?: string;
}

/**
 * 删一项的结局（同 topicFileOps.DeleteResult 的子集）。handed_over = 资料别的主题还在用，挪到了第一个替身的位置（movedTo）；
 * not_empty = 文件夹不空、没删，contents 是里面直接的子项。文件夹连内容一起删时，里面每一项各一行，排在文件夹那一行前面
 */
export interface McpDeleteOutcome {
  rel: string;
  kind: McpFileEntry['kind'];
  status: 'deleted' | 'handed_over' | 'not_empty' | 'needs_confirm' | 'failed';
  reason?: string;
  movedTo?: string;
  /** 页面：正文链到它的页面 rel */
  danglingFrom?: string[];
  contents?: Array<{ name: string; kind: McpFileEntry['kind'] }>;
}

/** 放 / 删一个替身的结局：exists = 那个文件夹里本来就有它的替身 */
export interface McpAliasOutcome {
  /** add：资料 id；remove：替身 rel */
  target: string;
  status: 'created' | 'exists' | 'removed' | 'failed';
  rel?: string;
  reason?: string;
}

/** 新建主题落盘后的身份：topics 表那一行 + 主题文件（新布局 `<题>/主题.md`，老布局 questions/ 下） */
export interface McpTopicRef {
  /** 表里没有这一行时为 null（主题的身份是文件，表是旧分组那一侧） */
  topicId: string | null;
  rel: string;
}

/** 发现出来的订阅地址（app 的 discoverFeed 的子集） */
export interface McpDiscoveredFeed {
  feedUrl: string;
  /** 站点声明了不止一个订阅地址时的全部候选（让用户选，manage_feeds follow 不自己挑） */
  candidates?: Array<{ url: string; title?: string }>;
}

/** manage_feeds update 改一个源的哪几项（只给要改的） */
export interface McpFeedPatch {
  /** true = 暂停拉取 */
  paused?: boolean;
  /** 拉取间隔（分钟） */
  intervalMin?: number;
  /** 放进哪个分类；null = 移出分类（未分类） */
  folderId?: string | null;
  /** 显示名称 */
  title?: string;
}

/**
 * 关系地图里一条关系的三种种类（同前端）：正文链接 link、主题收录 includes（主题 → 它的原文 /
 * 总结 / 概念 / 实体）、摘录挂原文 book。页头的五种页面关系已退役（需求四）。
 */
export type McpRelationKind = 'link' | 'includes' | 'book';

/**
 * 关系地图的一个节点。**id 带着身份**：页面是 `page:<rel>`、原文是 `book:<id>`——
 * 主题限范围那一步要靠它把 wiki 页面对回图上，别改这个前缀。
 */
export interface McpRelationMapNode {
  id: string;
  /** 页面的六类，或 'book'（原文本身也是节点） */
  type: McpWikiPageType | 'book';
  title: string;
  /** 只有原文节点有：books.id */
  bookId?: string;
  /** 原文已不在书库里（关系仍保留），页面一律 true */
  available: boolean;
}

/** 一条有向关系：合并边里的一项 */
export interface McpRelationMapRelation {
  source: string;
  target: string;
  kind: McpRelationKind;
}

/** 两个节点之间的一条边：去向已合并，具体方向与种类在 relations 里 */
export interface McpRelationMapEdge {
  source: string;
  target: string;
  relations: McpRelationMapRelation[];
}

/**
 * 整库关系图（前端 RelationMap 的子集）。**刻意只声明工具读得到的那几个字段**：
 * 图怎么建（正文链接、主题收录、摘录挂原文）全在前端 src/services/wiki/relationMap.ts，
 * core 只拿结果算概览与邻域，不认识 WikiIndex。
 */
export interface McpRelationMap {
  nodes: McpRelationMapNode[];
  edges: McpRelationMapEdge[];
}

/** 关注成功后 app 回给工具的东西 */
export interface McpFollowResult {
  feedId: string;
  title: string;
  siteUrl?: string | null;
  /** 首次拉取入库的条数（按现有逻辑一律标已看，不算更新） */
  itemCount: number;
}

/**
 * 只读工具的执行依赖。app 内的生产接线见 mcpBridgeService.productionMcpToolDeps，
 * 无头侧见 core/node/deps.ts 的 createNodeToolDeps，单测一律自己传桩。
 *
 * findChunk / listChapterChunks / listIndexStatus / searchBooks 只服务已下架的
 * search_library / read_source_context，等 RAG 恢复后跟着一起重新上架。
 *
 * 带 `?` 的是 **app 独有的能力**（订阅侧的拉新、抓全文、发现订阅地址、内置目录，wiki 侧的
 * 读页面——wiki 业务代码全在前端）：
 * 无头侧接不上，工具逻辑遇到字段缺席就按「app 未运行」降级，不当故障报。
 */
/** 界面语言：只有这两种，与 app 的 src/i18n 同一取值 */
export type McpUiLanguage = 'zh' | 'en';

export interface McpToolDeps {
  /**
   * app 的界面语言（settings 表 `ui_language`）：工具写进文件的固定文字、交给模型的规则按它取。
   * 每次调用现取——用户在 app 里切了语言，下一次调用立即生效；读不到 / 值不认识按中文。
   */
  uiLanguage: () => Promise<McpUiLanguage>;
  listBooks: () => Promise<McpBook[]>;
  /** 全部旧分组（books.topic_id 的取值域）。主题真源是 wiki 里的主题文件，见 McpTopic 的说明 */
  listTopics: () => Promise<McpTopic[]>;
  /** 全部书的索引进度（search_library 的未就绪警告读它） */
  listIndexStatus: () => Promise<McpBookIndexStatus[]>;
  /**
   * 一本书的纯文本正文（content_raw.raw_text）。转写类（format === 'transcript'）一律从 transcript_segments
   * 组文字稿（一句一行带时间与说话人，见 tools/transcript 的 formatTranscript）：content_raw 里存的是播客简介，
   * 有就作为「简介」放在文字稿前面。lang 只管说话人那几个字（说话人1 / Speaker 1），不传按中文。
   * browse_library 第 3 档直接读它，**不走 paragraph_chunks / 索引**——索引没建好也读得到。
   * 没有正文时返回空串（还没转写、或 EPUB 这类没存纯文本的格式）。
   */
  getBookRawText: (bookId: string, lang?: McpUiLanguage) => Promise<string>;
  /** 一份音视频的逐句转写（按 idx 升序）：读原文时报时长、transcribe_media 报句数与预览用。可选：不给就不报 */
  listTranscriptSegments?: (bookId: string) => Promise<McpTranscriptSegment[]>;
  /**
   * 一份音视频在 app 里此刻的转写任务状态（bookStore 的 transcribingIds / transcribeErrors）。
   * app 独有：字段缺席（无头侧）一律按 idle。
   */
  getTranscribeState?: (bookId: string) => Promise<McpTranscribeState>;
  /**
   * 一本书建索引时切好的章节（按书里的顺序）。EPUB 没有纯文本，读原文、在原文里搜都回落到它（见 tools/bookChapters）。
   * 可选：不给就当没有章节。
   */
  listBookChapters?: (bookId: string) => Promise<Array<{ title: string; text: string }>>;
  /** 按 id 取一个段落块；库里没有这个 id 时返回 null（read_source_context 据此报错） */
  findChunk: (chunkId: string) => Promise<McpChunk | null>;
  /** 同一章的全部段落块（按 seq 升序 = 原文顺序） */
  listChapterChunks: (chapterChunkId: string) => Promise<McpChunk[]>;
  searchBooks: (input: McpSearchInput) => Promise<McpSearchResult[]>;
  /** 按来源 URL 查已在架的书（import_article 先查重，命中就不再导一遍） */
  findBookBySourceUrl: (url: string) => Promise<McpBook | null>;

  // ── 订阅（check_feeds / manage_feeds）─────────────────────────────────────

  /** 全部已关注的源，按关注顺序（check_feeds 的来源名与 manage_feeds 的 list 都读它） */
  listFeeds: () => Promise<McpFeed[]>;
  /** 条目流，按「发布时间，没有就用到达时间」倒序；筛选条件见 McpFeedItemQuery */
  listFeedItems: (query: McpFeedItemQuery) => Promise<McpFeedItem[]>;
  /** 每个源的未看数与今天的条数；今天的上下界（含）由工具按本机时区算好传进来 */
  countFeedUpdates: (todayStart: number, todayEnd: number) => Promise<McpFeedUpdateCount[]>;
  /** 按 id 前缀找条目（短 ID 解析：唯一才算命中，多条把候选还给模型），不限状态 */
  findFeedItemsByIdPrefix: (prefix: string) => Promise<McpFeedItem[]>;
  /** 一个源下的条目数与其中已收录的份数（取关前要说清删几条、保留几份资料） */
  countFeedItems: (feedId: string) => Promise<{ total: number; saved: number }>;
  /** 改一条条目的状态（第 3 档读完标已看） */
  setFeedItemStatus: (itemId: string, status: McpFeedItemStatus) => Promise<void>;
  /** 补写正文：现抓回来的全文落库，下次读直接命中 */
  updateFeedItemContent: (itemId: string, contentHtml: string) => Promise<void>;
  /** 全部分类（feed_folders），按侧栏顺序；源归哪个分类看 McpFeed.folderId */
  listFeedFolders: () => Promise<McpFeedFolder[]>;
  /** 按到达时间取条目（速递窗口）：start ≤ fetched_at ≤ end，不限状态（已删除的由工具筛） */
  listFeedItemsFetchedBetween: (start: number, end: number) => Promise<McpFeedItem[]>;
  /** 未删除（status ≠ ignored）条目里最晚的到达时间，即速递的「数据截至」；一条都没有返回 null */
  latestFeedItemFetchedAt: () => Promise<number | null>;

  // ── 信息速递（check_feeds 素材档 / edit_page 的速递 create）──────────────────────
  //
  // 速递与主题介绍是 wiki 根下的普通文件（不进索引），两个宿主都能读写：app 走 wikiService，
  // 无头侧直接读写文件系统（wiki 根读 settings 表的 wiki_root）。所以这几件**不带 `?`**——
  // app 关着时定时任务照样能写速递（开发方案 §2.4 的分发）。没选过 wiki 目录时直接抛错说清楚。

  /** 全部速递的日期与页头（只读页头，正文要时 readDigest 单取） */
  listDigests: () => Promise<McpDigestEntry[]>;
  /** 一天的速递全文（含页头）；没有返回 null */
  readDigest: (date: string) => Promise<string | null>;
  /** 整份写入一天的速递（含页头），目录不在就建；app 侧写完广播 `reading:digest-written` */
  writeDigest: (date: string, text: string) => Promise<void>;
  /** wiki 根的「主题介绍.md」全文；没有返回 null */
  readTopicIntro: () => Promise<string | null>;
  /** 研究主题名（新布局的主题文件夹名 + 老布局 questions/ 下的主题文件） */
  listResearchTopics: () => Promise<string[]>;
  /** 总结与它属于的研究主题（新布局按所在主题文件夹，老布局 `输出/` 下读页头 topic） */
  listTopicSummaries: () => Promise<McpTopicSummary[]>;

  /** 让调度器把到期的源拉一遍（限时）。字段缺席 = app 没开，这一次只读库 */
  refreshDueFeeds?: (timeoutMs: number) => Promise<void>;
  /** 现抓一篇全文（Readability 那条链路），抓不动返回 null */
  fetchFullContent?: (url: string) => Promise<string | null>;
  /** 从一个站点 / RSS 地址发现订阅地址；找不到返回 null */
  discoverFeed?: (target: string) => Promise<McpDiscoveredFeed | null>;
  /** 关注一个源：登记（可直接放进分类）→ 抓图标 → 首次拉取（历史条目标已看） */
  followFeed?: (feedUrl: string, folderId?: string | null) => Promise<McpFollowResult>;
  /** 取消关注：删源连带删它的条目（已收录进主题的资料不动） */
  unfollowFeed?: (feedId: string) => Promise<void>;
  /** 改一个或几个源的设置（暂停 / 间隔 / 分类 / 名称），走 inboxStore 让界面跟着变 */
  updateFeeds?: (feedIds: string[], patch: McpFeedPatch) => Promise<void>;
  /** 订阅分类的增改删：删分类只删分组，里面的源退回未分类 */
  createFeedFolder?: (name: string) => Promise<McpFeedFolder>;
  renameFeedFolder?: (folderId: string, name: string) => Promise<void>;
  deleteFeedFolder?: (folderId: string) => Promise<void>;
  /** 批量改条目状态（manage_feeds mark）：seen 标已看 / ignored 删除，走 inboxStore 让蓝点跟着变 */
  setFeedItemsStatus?: (itemIds: string[], status: 'seen' | 'ignored') => Promise<void>;
  /** 内置精选目录（随 app 走的静态清单，无头侧没有） */
  listFeedDirectory?: () => Promise<McpDirectoryFeed[]>;

  // ── wiki（browse_topics）────────────────────────────────────────────────

  /**
   * 全库 wiki 页面的索引行（**主题也在里面**：question 页就是主题）。wiki 的业务代码全在前端
   * （src/services/wiki/），无头侧读不到，字段缺席 = app 没开：browse_topics 降级成按旧分组表回答，
   * 并在返回里注明那可能与 app 里的主题不一致。
   */
  listWikiPages?: () => Promise<McpWikiPage[]>;
  /** 一页的原始 markdown（含页头），rel 抄自 listWikiPages */
  readWikiPage?: (rel: string) => Promise<string>;
  /**
   * 一个目录里的全部文件与文件夹（不只 .md，带大小与修改时间；隐藏项、锁文件跳过）。dirRel 为空串 = wiki 根，
   * recursive 连子文件夹一起平铺。两侧都接（app 走 wikiService.listDir，无头侧直接调 core 的 wikiListDir），
   * browse_topics 按路径列文件夹、给文件卡片的大小都读它。目录不存在时抛错
   */
  listWikiEntries?: (dirRel: string, recursive: boolean) => Promise<McpWikiEntry[]>;
  /**
   * 全库的替身（rel → 它指向的书 id）。app 侧读 wiki 索引的 sourceRefs，无头侧扫 `* 引用.md` 读页头。
   * 缺席当没有替身
   */
  listAliases?: () => Promise<McpAlias[]>;
  /**
   * 一份图片资料缩成长边 maxEdge 的 JPEG（HEIC 等浏览器显示不了的格式先转），宽高是原图显示方向的尺寸，
   * 读得到 EXIF 拍摄时间就带 taken（毫秒）。app 独有：缺席 = app 没开，read 只给卡片；转不了返回 null
   */
  readImagePreview?: (bookId: string, maxEdge: number) => Promise<McpImagePreview | null>;
  /** PDF 的逐页文字（book_pages，按页码升序）；没存过（存量还没补抽完）返回空数组。两侧都接 */
  listBookPages?: (bookId: string) => Promise<McpBookPage[]>;
  /**
   * 整本重写一本 PDF 的逐页文字（扫描版识字后回写，has_text 按有没有字算）。无头侧接（内置助手识字用）；
   * app 侧的识字在主进程里自己写库，不经这里
   */
  saveBookPages?: (bookId: string, pages: Array<{ page: number; text: string }>) => Promise<void>;
  /**
   * 把 PDF 的一页渲染成长边 maxEdge 的 JPEG（没有文字层的页给模型看图用）。app 独有（渲染进程里的 pdf.js）：
   * 缺席 = app 没开；渲染失败返回 null
   */
  renderPdfPage?: (bookId: string, page: number, maxEdge: number) => Promise<McpImagePreview | null>;

  // ── 关系地图（browse_topics map）───────────────────────────────────────────

  /**
   * 整库关系图。建图的引擎在前端（src/services/wiki/relationMap.ts，与 app 内的关系地图同一份），
   * 无头侧读不到页面关系，字段缺席 = app 没开：browse_topics map 直接拒绝并让用户打开 app，
   * 不做降级——没有页面就没有关系可言，半张图比没有更误导。
   */
  getRelationMap?: () => Promise<McpRelationMap>;

  // ── 主题写入（manage_topics）───────────────────────────────────────────────
  //
  // 整件工具只在 app 侧跑（无头侧由 appBridge 整件转发），所以这几件缺席 = 接线出错，
  // 不按「app 没开」降级。字段形状刻意窄：core 只给名字、状态字面值与 rel，
  // 主题文件怎么落盘、索引怎么刷新全在 app 内的既有服务里，这里不复述一遍。

  /** 新建主题：登记一行 topics 表 + 落 questions/ 下的主题文件 + 「主题介绍.md」补一行简介。status 是页头值 */
  createTopic?: (name: string, status: string, intro: string) => Promise<McpTopicRef>;
  /** 改名：表与文件都改，并级联改反链与归属；返回新 rel 与改了几处反链 */
  renameTopic?: (
    topic: McpTopicRef,
    newName: string,
  ) => Promise<{ rel: string; backlinks: number }>;
  /** 改状态：只动主题文件页头 `status:` 那一行，再刷新单页索引。status 是页头值 */
  setTopicStatus?: (rel: string, status: string) => Promise<void>;
  /**
   * 删主题（同主题首页的删除）：删主题文件夹与里面的页面；里面存放的资料回到待整理，别的主题有它替身的交给第一个替身的位置。
   * 返回删了几篇页面、几份资料回到待整理、几份交给了别的主题
   */
  deleteTopic?: (topic: McpTopicRef) => Promise<{ removedPages: number; booksToInbox: number; booksHandedOver: number }>;

  // ── 文件写入（manage_files）───────────────────────────────────────────────
  //
  // 同主题写入：整件只在 app 侧跑，缺席 = 接线出错。app 侧一律走 topicFileOps（左栏的建、挪、改名、删、替身同一份），
  // 写完刷新文件树与索引。逐项执行，一项失败不拦其他项，结局逐项回来。

  /** 在 dirRel 里建文件夹 name（路径必须还空着），返回新文件夹的 rel */
  makeWikiFolder?: (dirRel: string, name: string) => Promise<string>;
  /** 把一批东西挪进 targetDir（主题、主题里的文件夹或待整理），逐项给结局 */
  moveWikiEntries?: (entries: McpFileEntry[], targetDir: string) => Promise<McpMoveOutcome[]>;
  /** 改名：页面连反链一起改（linkedPages = 跟着改了链接的页面数），文件夹同层撞名拒绝；资料与替身不支持 */
  renameWikiEntry?: (entry: McpFileEntry, newName: string) => Promise<{ rel: string; linkedPages: number }>;
  /** 删一批东西：资料没有别的主题在用就真删；文件夹不空要 withContents 才删 */
  deleteWikiEntries?: (entries: McpFileEntry[], opts: { withContents: boolean }) => Promise<McpDeleteOutcome[]>;
  /** 在 destDir 放这几份资料的替身 */
  addAliases?: (bookIds: string[], destDir: string) => Promise<McpAliasOutcome[]>;
  /** 删这几个替身，资料本身不动 */
  removeAliases?: (rels: string[]) => Promise<McpAliasOutcome[]>;
  /**
   * 从外部导入进 destDir（相对 wiki 根）：网址、本机文件、本机文件夹（保留结构）、订阅条目。
   * 去重同界面（见 McpPlacedImport），逐条给结局不抛错；没在等待窗口内导完的转后台，导完照样落在 destDir
   */
  importInto?: (sources: McpImportSource[], destDir: string) => Promise<McpPlacedImport[]>;

  // ── 页面写入（edit_page）─────────────────────────────────────────────────
  //
  // 与主题写入同一条纪律：整件工具只在 app 侧跑，缺席 = 接线出错。形状同样刻意窄——
  // **校验全在 core**（页头、链接、块 id、唯一命中都是纯函数），app 那侧只负责落盘：
  // 建页复用既有的 createSummaryPage / createKnowledgePage / createTopicOutput，
  // 改页头复用 serializeWikiMeta，写盘走 wikiService.writeFile（默认 git 提交）。

  /**
   * 建一张页面并写进正文：kind 决定落哪个目录，标题由 app 侧按既有起名规则定
   * （老的 source 页自动用资料标题）。返回落盘的 rel 与最终标题（撞名时可能带后缀）。
   * edit_page 建页面一律走 output（主题里的页面）；source 只留给老调用方。
   */
  createWikiPage?: (input: {
    kind: 'output' | 'source';
    /** 页面的标题；source 页不传 */
    title?: string;
    /** 页面属于哪个主题（主题名） */
    topic?: string;
    /** 落在哪个文件夹（相对 wiki 根，主题里的子文件夹）；不给 = 主题根 */
    dir?: string;
    /** source 页挂的那份资料 */
    bookId?: string;
    body: string;
  }) => Promise<{ rel: string; title: string }>;
  /** 整份写回一页（含页头），默认 git 提交，写完刷新这一页的索引 */
  writeWikiPage?: (rel: string, content: string) => Promise<void>;

  // ── 转写（transcribe_media）───────────────────────────────────────────────
  //
  // 整件工具只在 app 侧跑（转写的进度、Key 与后台任务都在 app 里），缺席 = 接线出错。

  /**
   * 开一次转写：找书、核对是音视频、核对百炼 Key、没在跑才在后台开跑，**立即返回**不等结果。
   * cleanup 不传按用户设置；force 跳过转写缓存重新识别（会重新计费）。
   */
  startTranscription?: (
    bookId: string,
    opts: { cleanup?: boolean; force?: boolean },
  ) => Promise<McpStartTranscriptionResult>;
  /** 一份转写中的任务当前在哪一步（进度条上那句话）；没有返回 null */
  getTranscribeProgress?: (bookId: string) => Promise<string | null>;
}

/**
 * 工具结果里附带的一张图（base64）。工具的返回对象可以带顶层字段 `images: McpToolImage[]`，
 * 各出口（MCP 服务、云端中转、app 内助手）把它拆出来转成各自的图片内容块，其余部分照旧序列化成文字（见 toolImages）
 */
export interface McpToolImage {
  mime: string;
  data: string;
}

/** 一张给模型看的图与它的尺寸（readImagePreview / renderPdfPage 的结果） */
export interface McpImagePreview extends McpToolImage {
  width: number;
  height: number;
  /** 拍摄时间（毫秒），只有图片资料读得到 EXIF 时才有 */
  taken?: number;
}

/** PDF 的一页（book_pages 一行） */
export interface McpBookPage {
  /** 页码，从 1 起 */
  page: number;
  text: string;
  /** 这一页抽得到文字；扫描页、空白页为 false */
  hasText: boolean;
}

export interface McpToolReply {
  id: number;
  ok: boolean;
  result?: unknown;
  error?: string;
}
