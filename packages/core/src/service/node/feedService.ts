/**
 * 订阅与速递在知识库服务里的装配（架构 v2 任务 B2）：给 createFeedService 配上 Node 这边的东西——
 * 条目正文入库消毒、速递文件读写（服务持有的 wiki 根）、RSSHub 实例与界面语言跟着设置走、定时拉取。
 *
 * 网络：订阅抓取用 Node 自带的 fetch（configureFeeds 的缺省）。主进程原来替界面转发外网请求（electron/http.ts）
 * 用的也是 Node 自带的 fetch，代理口径不变。
 */
import sanitizeHtml from 'sanitize-html';

import type { ChangeBus } from '../../api/client.js';
import { configureFeeds } from '../../feeds/config.js';
import { normalizeInstance } from '../../feeds/rsshub.js';
import { DIGEST_DIR, digestRel, isDigestDate, parseDigestFile } from '../../tools/digest.js';
import { setUiLanguage } from '../../uiLang.js';
import { wikiEnsureDir, wikiListTree, wikiReadFile, wikiWriteFile } from '../../wiki/index.js';
import { createFeedService, type DigestStore, type FeedService } from '../feeds.js';
import { settingsRepo } from '../settings.js';
import type { Repository } from './repository.js';

/**
 * 条目正文的消毒白名单：与界面 src/services/htmlSanitize.ts 的 PURIFY_CONFIG 同一份口径（标签、属性、协议、
 * 只放行排版类内联样式、图片一律 no-referrer）。服务里没有 DOM，用 sanitize-html；界面渲染时还会再过一遍 DOMPurify。
 */
const ALLOWED_TAGS = [
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'p', 'br', 'hr',
  'strong', 'b', 'em', 'i', 'u', 's', 'del', 'ins',
  'ul', 'ol', 'li',
  'blockquote', 'pre', 'code',
  'figure', 'figcaption', 'img',
  'a', 'abbr', 'cite', 'time',
  'table', 'thead', 'tbody', 'tr', 'th', 'td',
  'div', 'span', 'section', 'article', 'aside',
];
const ALLOWED_ATTR = ['href', 'src', 'alt', 'title', 'class', 'id', 'target', 'rel', 'width', 'height', 'loading', 'referrerpolicy', 'style'];
const ALLOWED_CSS_PROPS = [
  'text-align', 'text-indent', 'font-weight', 'font-style', 'font-size', 'line-height',
  'letter-spacing', 'word-break', 'white-space',
  'text-decoration', 'text-decoration-line',
  'margin', 'margin-top', 'margin-right', 'margin-bottom', 'margin-left',
  'padding', 'padding-top', 'padding-right', 'padding-bottom', 'padding-left',
  'width', 'height', 'max-width', 'min-width',
  'border', 'border-top', 'border-right', 'border-bottom', 'border-left',
  'border-width', 'border-style', 'border-radius',
  'vertical-align',
];
/** 值里出现括号、引号、反斜杠或 javascript 字样的声明整条丢（同 htmlSanitize 的 UNSAFE_CSS_VALUE） */
const SAFE_CSS_VALUE = /^(?!.*(?:[()"'\\]|javascript)).+$/i;

const SANITIZE_OPTIONS: sanitizeHtml.IOptions = {
  allowedTags: ALLOWED_TAGS,
  allowedAttributes: { '*': ALLOWED_ATTR },
  allowedSchemes: ['http', 'https', 'mailto', 'tel', 'callto', 'sms', 'cid', 'xmpp', 'asset'],
  allowedSchemesAppliedToAttributes: ['href', 'src'],
  allowProtocolRelative: true,
  allowedStyles: { '*': Object.fromEntries(ALLOWED_CSS_PROPS.map(prop => [prop, [SAFE_CSS_VALUE]])) },
  // script / style / textarea 等连内容一起丢；其余不认识的标签剥掉外壳、留下文字（同 DOMPurify）
  nonTextTags: ['script', 'style', 'textarea', 'option', 'noscript', 'iframe', 'form', 'select', 'button'],
  transformTags: {
    // 微信图床防盗链：正文图片一律不带 Referer（同 htmlSanitize 的 afterSanitizeAttributes 钩子）
    img: (tagName, attribs) => ({ tagName, attribs: { ...attribs, referrerpolicy: 'no-referrer' } }),
  },
};

export function sanitizeFeedHtml(html: string): string {
  return sanitizeHtml(html, SANITIZE_OPTIONS);
}

/** 速递文件：wiki 根下 digests/YYYY-MM-DD.md，不进索引；根由服务持有（wiki 索引跟着设置 wiki_root 换） */
function digestStore(currentRoot: () => string | null): DigestStore {
  const root = () => {
    const r = currentRoot();
    // i18n-exception: 给调用方的错误说明
    if (!r) throw new Error('还没有设置知识库目录');
    return r;
  };
  const datePattern = new RegExp(`^${DIGEST_DIR}/(\\d{4}-\\d{2}-\\d{2})\\.md$`);
  return {
    async list() {
      const r = root();
      const dates = (await wikiListTree(r))
        .map(entry => datePattern.exec(entry.relPath)?.[1])
        .filter((date): date is string => !!date && isDigestDate(date))
        .sort();
      const out = [];
      for (const date of dates) out.push({ date, meta: parseDigestFile(await wikiReadFile(r, digestRel(date)), date).meta });
      return out;
    },
    async read(date) {
      const r = root();
      try {
        return await wikiReadFile(r, digestRel(date));
      } catch (e) {
        // 文件不在 = 这天没写；读失败但文件在树上的照常抛
        const tree = await wikiListTree(r).catch(() => null);
        if (!tree || tree.some(entry => entry.relPath === digestRel(date))) throw e;
        return null;
      }
    },
    async write(date, text) {
      const r = root();
      await wikiEnsureDir(r, DIGEST_DIR);
      await wikiWriteFile(r, digestRel(date), text);
    },
  };
}

export interface ServiceFeedsOptions {
  repo: Repository;
  bus: ChangeBus;
  currentRoot: () => string | null;
  note: (record: { kind: string; [key: string]: unknown }) => void;
  /** 定时拉取（缺省开；测试关掉） */
  schedule?: boolean;
  tickMs?: number;
}

export function startServiceFeeds(opts: ServiceFeedsOptions): FeedService & { close(): void } {
  const settings = settingsRepo(opts.repo.db);
  let rssHub: string | null = null;
  configureFeeds({ rssHubInstance: () => normalizeInstance(rssHub ?? '') });
  // 报给用户看的原因（关注失败、拉取失败记进 last_error）按界面语言出
  void settings.get('ui_language').then(v => setUiLanguage(v === 'en' ? 'en' : 'zh'), () => undefined);
  void settings.get('rsshub_instance').then(v => { if (typeof v === 'string') rssHub = v; }, () => undefined);
  const unsubscribe = opts.bus.subscribe(m => {
    if (m.type !== 'changes') return;
    for (const c of m.changes) {
      if (c.entity !== 'setting') continue;
      if (c.key === 'ui_language') setUiLanguage(c.op === 'upsert' && c.value === 'en' ? 'en' : 'zh');
      if (c.key === 'rsshub_instance') rssHub = c.op === 'upsert' && typeof c.value === 'string' ? c.value : null;
    }
  });

  const service = createFeedService({
    db: opts.repo.db,
    batch: statements => opts.repo.executeBatch(statements),
    sanitizeHtml: sanitizeFeedHtml,
    bus: opts.bus,
    digests: digestStore(opts.currentRoot),
    note: opts.note,
    ...(opts.tickMs !== undefined ? { tickMs: opts.tickMs } : {}),
  });
  if (opts.schedule !== false) service.start();
  return {
    ...service,
    close() {
      service.stop();
      unsubscribe();
    },
  };
}
