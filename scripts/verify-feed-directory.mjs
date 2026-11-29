/**
 * verify-feed-directory.mjs — 内置精选目录的活性校验（发版前跑一遍）。
 *
 * 目录是随 app 走的静态 JSON，源死了 app 里不会自己发现，只能靠这一脚本：
 * 每条拉一次，body 前 4KB 里能看见 <rss / <feed / <rdf:RDF 就算活着。
 * 顺带校验字段齐全、标记合法与 url 全局唯一（重复的会在库里撞 UNIQUE，导入时被静默跳过），
 * 以及英文界面要用的字段：英文源要有 descEn，含英文源的分类要有 titleEn（有 desc 的还要 descEn），且都不能夹中文。
 * 带 guarded（人机验证）或 unverified（收录时不可达）标记的源拉不到只算警告，不让脚本失败。
 *
 * 纯 Node（>=20 自带 fetch），不装依赖：`pnpm feeds:verify`；只跑结构校验、不联网：`pnpm feeds:verify --shape-only`。
 */
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIRECTORY = path.join(ROOT, 'src/data/feedDirectory.json');

const CONCURRENCY = 12;
const TIMEOUT_MS = 25_000;
// 公共实例对陌生 UA 更容易 403，带上产品名比裸 fetch 好过；同时也让对面知道是谁在敲。
const USER_AGENT = 'Wenji/1.0';
const MARKERS = ['<rss', '<feed', '<rdf:RDF'];
const TAGS = new Set(['paywall', 'frequent', 'wechat', 'guarded', 'unverified']);
const KNOWN_FLAKY = ['guarded', 'unverified'];
const CJK = /[\u3000-\u303f\u3400-\u9fff\uf900-\ufaff\uff00-\uffef]/;

// 外刊书籍：存的是 GitHub 上杂志文件夹的网页，app 拉取时改调文件树接口（src/services/feed/magazineFeeds.ts）。
// 这里同样查文件树：文件夹里还有 epub 就算活着。
const MAGAZINE_URL = /^https:\/\/github\.com\/hehonghui\/awesome-english-ebooks\/tree\/[^/]+\/([^/]+)\/?$/;
const MAGAZINE_TREE_API = 'https://api.github.com/repos/hehonghui/awesome-english-ebooks/git/trees/master?recursive=1';
let magazineTree = null;

async function probeMagazine(feed, dir) {
  try {
    magazineTree ??= fetch(MAGAZINE_TREE_API, { headers: { 'User-Agent': USER_AGENT } })
      .then(res => (res.ok ? res.json() : Promise.reject(new Error(`HTTP ${res.status}`))));
    const tree = (await magazineTree).tree ?? [];
    const hasIssue = tree.some(entry => entry.type === 'blob' && entry.path.startsWith(`${dir}/`) && /\.epub$/i.test(entry.path));
    return hasIssue ? { feed, ok: true } : { feed, ok: false, reason: 'no epub in folder' };
  } catch (e) {
    return { feed, ok: false, reason: e instanceof Error ? e.message : String(e) };
  }
}

async function probe(feed) {
  const magazineDir = MAGAZINE_URL.exec(feed.url)?.[1];
  if (magazineDir) return probeMagazine(feed, magazineDir);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(feed.url, {
      redirect: 'follow',
      signal: controller.signal,
      headers: { 'User-Agent': USER_AGENT, Accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml, */*' },
    });
    if (!res.ok) return { feed, ok: false, reason: `HTTP ${res.status}` };
    // 只看开头 4KB：feed 的根元素一定在最前面，整份下下来纯属浪费（有的源上兆）。
    const head = (await res.text()).slice(0, 4096);
    if (!MARKERS.some(marker => head.includes(marker))) {
      return { feed, ok: false, reason: `HTTP ${res.status} 但不像 feed` };
    }
    return { feed, ok: true };
  } catch (error) {
    const reason = error?.name === 'AbortError' ? `超时 ${TIMEOUT_MS / 1000}s` : (error?.message ?? String(error));
    return { feed, ok: false, reason };
  } finally {
    clearTimeout(timer);
  }
}

/** 固定并发的工作池：几百个源一把梭出去会被当成攻击，也容易把本机端口耗光。 */
async function runPool(feeds) {
  const results = [];
  let cursor = 0;
  const workers = Array.from({ length: Math.min(CONCURRENCY, feeds.length) }, async () => {
    while (cursor < feeds.length) {
      const feed = feeds[cursor++];
      results.push(await probe(feed));
    }
  });
  await Promise.all(workers);
  return results;
}

/** 英文界面用的字段：必须是非空字符串，且不能夹中文（漏翻的典型样子）。 */
function checkEnglish(problems, value, where) {
  if (typeof value !== 'string' || !value.trim()) problems.push(`缺${where}`);
  else if (CJK.test(value)) problems.push(`含中文字符的${where}`);
}

function checkShape(directory) {
  const problems = [];
  const seen = new Map();
  for (const category of directory.categories ?? []) {
    if (!category.id || !category.title || !Array.isArray(category.feeds)) {
      problems.push(`分类字段不全：${JSON.stringify(category.id ?? category)}`);
      continue;
    }
    if (category.desc !== undefined && (typeof category.desc !== 'string' || !category.desc.trim())) {
      problems.push(`分类说明为空：${category.id}`);
    }
    if (category.feeds.some(feed => feed.lang === 'en')) {
      checkEnglish(problems, category.titleEn, `分类英文名（titleEn）：${category.id}`);
      if (category.desc !== undefined) checkEnglish(problems, category.descEn, `分类英文说明（descEn）：${category.id}`);
    }
    for (const feed of category.feeds) {
      const where = `${category.id} · ${feed.title ?? '(无标题)'}`;
      if (!feed.title || !feed.url || !feed.desc) problems.push(`字段不全：${where}`);
      if (feed.lang !== 'en' && feed.lang !== 'zh') problems.push(`lang 非法（${feed.lang}）：${where}`);
      if (feed.lang === 'en') checkEnglish(problems, feed.descEn, `英文介绍（descEn）：${where}`);
      if (feed.tags !== undefined) {
        if (!Array.isArray(feed.tags)) problems.push(`tags 不是数组：${where}`);
        else for (const tag of feed.tags) if (!TAGS.has(tag)) problems.push(`tag 非法（${tag}）：${where}`);
      }
      if (seen.has(feed.url)) problems.push(`url 重复：${feed.url}（${seen.get(feed.url)} / ${where}）`);
      else seen.set(feed.url, where);
    }
  }
  return problems;
}

const directory = JSON.parse(await readFile(DIRECTORY, 'utf8'));
const feeds = directory.categories.flatMap(category =>
  category.feeds.map(feed => ({ ...feed, category: category.id })),
);

const problems = checkShape(directory);
if (problems.length) {
  console.error(`结构校验不通过（${problems.length} 处）：`);
  for (const problem of problems) console.error(`  · ${problem}`);
  process.exit(1);
}

if (process.argv.includes('--shape-only')) {
  console.log(`结构校验通过：目录 v${directory.version}（${directory.updatedAt}），${directory.categories.length} 个分类、${feeds.length} 个源`);
  process.exit(0);
}

console.log(`目录 v${directory.version}（${directory.updatedAt}）：${directory.categories.length} 个分类、${feeds.length} 个源，开始拉取…`);
const started = Date.now();
const results = await runPool(feeds);
const flaky = r => r.feed.tags?.some(tag => KNOWN_FLAKY.includes(tag));
const warned = results.filter(r => !r.ok && flaky(r));
const failed = results.filter(r => !r.ok && !flaky(r));
const passed = results.filter(r => r.ok).length;
const seconds = ((Date.now() - started) / 1000).toFixed(1);

if (warned.length) {
  console.warn(`\n警告 ${warned.length} 个（已知开着人机验证或收录时不可达的站点，不算失败）：`);
  for (const { feed, reason } of warned) {
    console.warn(`  · [${reason}] [${feed.tags.filter(tag => KNOWN_FLAKY.includes(tag)).join(',')}] ${feed.title} — ${feed.url}`);
  }
}

if (failed.length) {
  console.error(`\n失败 ${failed.length} / ${feeds.length}（${seconds}s）：`);
  for (const { feed, reason } of failed) {
    console.error(`  · [${reason}] ${feed.title} — ${feed.url}`);
  }
  process.exit(1);
}

console.log(`\n通过：${passed} / ${feeds.length}，警告 ${warned.length}（${seconds}s）`);
