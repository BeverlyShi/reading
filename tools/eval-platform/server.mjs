#!/usr/bin/env node
/**
 * 投资覆盖评测平台——本地主控服务（零依赖）。
 *
 * 定位：读 app 已落盘的评测数据做展示与分析；同时作为 app 的主控端——写指令文件
 * 让 dev 态的 app（evalCommandWatcher.ts）执行跑批/停止/导出题目/在线编辑题目集，
 * 不直接触碰 app 的运行时状态，全部通过文件通道联动。
 * 数据源与指令通道（均在 AppData/dev-logs 下）：
 *  - investment-coverage-evals/investment-coverage-*.json  run 文件（每题结果+判分）
 *  - investment-coverage-evals/run-status.json             进行中批次的轻量进度
 *  - investment-coverage-evals/question-set.override.json  题目集（存在即完整替换内置集）
 *  - investment-coverage-evals/active-topic.json           当前生效的内容库主题名（切主题指针）
 *  - investment-coverage-evals/themes/<slug>.json          主题库：{ name, topicName, questions[] }
 *  - investment-coverage-evals/eval-command.json           平台→app 指令（start/stop/export-questions）
 *  - investment-coverage-evals/eval-command-ack.json        app→平台 指令回执
 *  - investment-coverage-evals/app-heartbeat.json           app 心跳（在线/当前分支/dirty/分支列表）
 *  - prompt-evals/prompt-lab-result.json                    探测环 Prompt 实验台最新结果
 *  - prompt-evals/prompt-eval-<id>.json                     探测环 Prompt 测试历史结果
 *  - prompt-evals/research-prompt-lab-result.json           研究环 Prompt 实验台最新结果
 *  - prompt-evals/research-prompt-eval-<id>.json            研究环 Prompt 测试历史结果
 *  - chat-trace/chat-trace-*.ndjson                        trace 事件（runId/questionId 关联；
 *      BEV-368 起日常对话额外带 conversationId/taskId 关联，见 /api/conversations + reading-sby.db）
 * 另有一路只读 sqlite（AppData/reading-sby.db，RAG_EVAL_DB 可覆盖）：对话列表
 * （/api/conversations）与研究环实验台的会话列表（/api/research-sessions）都从库里直接读，
 * 不经指令通道——那是数据不是代码，跟 app 正在跑哪条分支无关。
 *
 * 启动：pnpm eval:platform（端口 1424，EVAL_PLATFORM_PORT 可覆盖；
 *       日志目录默认 macOS AppData，EVAL_LOGS_DIR 可覆盖）。
 */
import { createServer } from 'node:http';
import { readFile, readdir, writeFile, mkdir, unlink } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import {
  normalizeSet, detectSchema, validateRagSetV2, loadCorpus, loadCorpusFingerprint, checkAnchors,
  runRetrievalEval, runProductRetrievalEval, computeSlices, nonRecallDimensionKeys, createProxyClient,
} from '../../scripts/rag-eval-core.mjs';
import { ensureFtsTokenizeBin, createNodeRetrievalPorts } from '../../scripts/rag-eval-node-ports.mjs';
import { collectAgentMetrics } from '../../scripts/agent-metrics-core.mjs';

const execFileAsync = promisify(execFile);

const PORT = Number(process.env.EVAL_PLATFORM_PORT || 1424);
const LOGS_DIR = process.env.EVAL_LOGS_DIR
  || join(homedir(), 'Library/Application Support/com.tauri-app.reading-sby/dev-logs');
const EVALS_DIR = join(LOGS_DIR, 'investment-coverage-evals');
const TRACE_DIR = join(LOGS_DIR, 'chat-trace');
const PROMPT_EVALS_DIR = join(LOGS_DIR, 'prompt-evals');
const PROMPT_LAB_RESULT_FILE = join(PROMPT_EVALS_DIR, 'prompt-lab-result.json');
const RESEARCH_PROMPT_LAB_RESULT_FILE = join(PROMPT_EVALS_DIR, 'research-prompt-lab-result.json');
// BEV-368：主题库——每个主题一个文件 { name, topicName, questions[] }。切主题时把
// questions 写进 question-set.override.json（格式不变），topicName 写进 active-topic.json。
const THEMES_DIR = join(EVALS_DIR, 'themes');
const HERE = dirname(fileURLToPath(import.meta.url));

/** run 文件名白名单：仅允许既定前缀+安全字符，杜绝路径穿越。 */
const RUN_FILE_RE = /^investment-coverage-[\w.-]+\.json$/;

// ── BEV-378：RAG 检索层测评（题集管理 + 检索链运行）────────────────────────
// 题集在仓库 scripts/ 下（rag-eval-*.json，进版本库）；运行结果落 LOGS_DIR/rag-evals。
const SCRIPTS_DIR = join(HERE, '../../scripts');
const RAG_RUNS_DIR = join(LOGS_DIR, 'rag-evals');
const RAG_SET_FILE_RE = /^rag-eval-[\w.-]+\.json$/;
const RAG_RUN_FILE_RE = /^rag-run-[\w.-]+\.json$/;
// 语料 sqlite：与 App 同一个库（dev-logs 的上一级）；RAG_EVAL_DB 可覆盖。
const RAG_DB_PATH = process.env.RAG_EVAL_DB || join(LOGS_DIR, '..', 'reading-sby.db');
// BEV-378 A1：product 链路用 Node 适配器接产品真实检索核心，src-tauri 目录供编译 fts-tokenize。
const SRC_TAURI_DIR = join(HERE, '../../src-tauri');

function assertRagSetFile(file) {
  if (typeof file !== 'string' || !RAG_SET_FILE_RE.test(file)) throw new Error('非法题集文件名');
  return file;
}

async function listRagSets() {
  const names = (await readdir(SCRIPTS_DIR).catch(() => []))
    .filter(name => RAG_SET_FILE_RE.test(name)).sort();
  const sets = [];
  for (const name of names) {
    try {
      const raw = JSON.parse(await readFile(join(SCRIPTS_DIR, name), 'utf8'));
      const set = normalizeSet(raw);
      sets.push({
        file: name,
        topic: set.topic,
        book: set.book,
        schema: set.schema,
        questionCount: set.questions.length,
        anchorCount: set.questions.reduce((n, q) => n + q.anchors.length, 0),
      });
    } catch {
      // 损坏文件跳过，不拖垮列表。
    }
  }
  return sets;
}

/** 语料加载降级封装：sqlite 不可用/库缺失/主题不存在 → available:false，不抛出。 */
async function tryLoadRagCorpus(topicName) {
  try {
    const { chunks } = await loadCorpus(RAG_DB_PATH, topicName);
    return { available: true, chunks, normTexts: chunks.map(c => c.normText), poolSize: chunks.length };
  } catch (error) {
    return { available: false, reason: error instanceof Error ? error.message : String(error) };
  }
}

/** embedding 代理凭证：URL 读仓库根 .env；token 优先环境变量，退 macOS Keychain。 */
async function loadRagProxyClient() {
  const env = await readFile(join(HERE, '../..', '.env'), 'utf8')
    .catch(() => { throw new Error('读取仓库根 .env 失败（缺 VITE_EMBEDDING_PROXY_URL）'); });
  const m = env.match(/VITE_EMBEDDING_PROXY_URL\s*=\s*"?([^"\s]+)"?/);
  if (!m) throw new Error('.env 中找不到 VITE_EMBEDDING_PROXY_URL');
  let token = process.env.SILICONFLOW_PROXY_TOKEN || '';
  if (!token) {
    try {
      const { stdout } = await execFileAsync(
        'security',
        ['find-generic-password', '-s', 'reading-sby', '-a', 'siliconflow-proxy', '-w'],
      );
      token = stdout.trim();
    } catch {
      throw new Error('获取代理 token 失败（Keychain 不可用，可设 SILICONFLOW_PROXY_TOKEN 环境变量）');
    }
  }
  return createProxyClient({ proxyUrl: m[1].replace(/\/$/, ''), token });
}

/** 主题下的书（BEV-378 A1 product 链路枚举用）：主题不存在或无书直接抛错，不静默降级。 */
function listTopicBooks(topicName) {
  const db = new DatabaseSync(RAG_DB_PATH, { readOnly: true });
  try {
    const topic = db.prepare('SELECT id FROM topics WHERE name = ?').get(topicName);
    if (!topic) throw new Error(`找不到主题：${topicName}`);
    const rows = db.prepare('SELECT id, title FROM books WHERE topic_id = ?').all(topic.id);
    if (rows.length === 0) throw new Error(`主题「${topicName}」下没有书`);
    return rows;
  } finally {
    db.close();
  }
}

/** 进行中的 RAG 检索评测（单并发；结果落盘后回到 idle/done）。 */
let ragRunState = { state: 'idle' };

async function executeRagRun(file, rawSet, config) {
  try {
    const set = normalizeSet(rawSet);
    // BEV-378 A1：默认 product（调用产品真实检索链路）；legacy 是重实现对照臂。
    const pipeline = config.pipeline === 'legacy' ? 'legacy' : 'product';
    const corpus = await tryLoadRagCorpus(set.topic);
    if (!corpus.available) throw new Error(`语料不可达：${corpus.reason}`);
    const client = await loadRagProxyClient();
    // BEV-378 A3 方案 4：语料指纹随结果落盘，语料重写时基线失效可被显式发现。
    const corpusFingerprint = await loadCorpusFingerprint(RAG_DB_PATH, set.topic);
    ragRunState = { ...ragRunState, poolSize: corpus.poolSize };

    let results;
    if (pipeline === 'legacy') {
      results = await runRetrievalEval({
        set,
        chunks: corpus.chunks,
        embedQueries: texts => client.embedQueries(texts),
        rerank: (query, docs) => client.rerank(query, docs),
        config,
        onProgress: (done, total) => { ragRunState = { ...ragRunState, progress: { done, total } }; },
      });
    } else {
      const bookRows = listTopicBooks(set.topic);
      const bookIds = bookRows.map(b => b.id);
      const bookTitles = new Map(bookRows.map(b => [b.id, b.title]));
      const ftsBinPath = ensureFtsTokenizeBin(SRC_TAURI_DIR);
      const db = new DatabaseSync(RAG_DB_PATH, { readOnly: true });
      try {
        const ports = createNodeRetrievalPorts({ db, ftsBinPath, proxyClient: client });
        results = await runProductRetrievalEval({
          set,
          bookIds,
          ports,
          config,
          bookTitles,
          onProgress: (done, total) => { ragRunState = { ...ragRunState, progress: { done, total } }; },
        });
      } finally {
        db.close();
      }
    }

    // 保存题集时未通过校验的锚点（tentative/unvalidated）已在 results.baseline 上体现。
    // BEV-378 B1/B2：'all'（headline 总计）需摘除声明为 e2e-only 的维度（如 D6/D7）——
    // 考点在生成层，锚点召回数字不表达任何东西；分维度（'dimension'）切片不摘除，行照留供参考。
    const nonRecallDims = nonRecallDimensionKeys(set.dimensions);
    const groupKeys = ['dimension', 'type', 'operation', 'trap', 'all'];
    const slices = {}, baselineSlices = {};
    for (const key of groupKeys) {
      const opts = key === 'all' ? { excludeDimensions: nonRecallDims } : {};
      slices[key] = computeSlices(results, key, opts);
      baselineSlices[key] = computeSlices(results, key, { baselineOnly: true, ...opts });
    }
    const e2eAnchorTotal = Object.entries(slices.dimension ?? {})
      .reduce((n, [k, s]) => n + (nonRecallDims.has(k) ? s.n : 0), 0);
    const output = {
      ranAt: new Date().toISOString(),
      setFile: file,
      topic: set.topic,
      schema: set.schema,
      pipeline,
      config,
      poolSize: corpus.poolSize,
      corpusFingerprint,
      slices,
      baselineSlices,
      metricLayerNote: {
        nonRecallDimensions: [...nonRecallDims],
        retrievalAnchors: slices.all?.['总计']?.n ?? 0,
        e2eAnchors: e2eAnchorTotal,
      },
      results,
    };
    const resultFile = `rag-run-${output.ranAt.replace(/[:.]/g, '-')}.json`;
    await mkdir(RAG_RUNS_DIR, { recursive: true }).catch(() => {});
    await writeFile(join(RAG_RUNS_DIR, resultFile), JSON.stringify(output, null, 2));
    ragRunState = { state: 'done', file, resultFile, finishedAt: output.ranAt };
  } catch (error) {
    ragRunState = { state: 'error', file, error: error instanceof Error ? error.message : String(error) };
  }
}

async function listRagRuns() {
  const names = (await readdir(RAG_RUNS_DIR).catch(() => []))
    .filter(name => RAG_RUN_FILE_RE.test(name));
  const runs = [];
  for (const name of names) {
    try {
      const full = JSON.parse(await readFile(join(RAG_RUNS_DIR, name), 'utf8'));
      runs.push({
        file: name,
        ranAt: full.ranAt,
        setFile: full.setFile,
        topic: full.topic,
        config: full.config,
        poolSize: full.poolSize,
        total: full.slices?.all?.['总计'] ?? null,
        baselineTotal: full.baselineSlices?.all?.['总计'] ?? null,
        metricLayerNote: full.metricLayerNote ?? null, // BEV-378 B1/B2：透传，旧结果文件无此字段则为 null
      });
    } catch {
      // 半写状态或损坏文件跳过。
    }
  }
  runs.sort((a, b) => String(b.ranAt || '').localeCompare(String(a.ranAt || '')));
  return runs;
}

const SOURCE_MODES = ['单书', '跨书', '书网混合', '纯联网'];
const OPERATIONS = ['事实定位', '概括归纳', '多跳推理', '比较对照', '论证评估', '综合建构'];
const TRAPS = ['无答案', '来源矛盾', '错误前提', '强干扰', '时效失效', '概念假同义'];

/** 与 app 侧 investmentQuestionOverride.ts 同一套校验规则，双端各自把关。 */
function validateQuestions(parsed) {
  if (!Array.isArray(parsed) || parsed.length === 0) throw new Error('题目集须为非空数组');
  parsed.forEach((q, i) => {
    const at = `第 ${i + 1} 题`;
    if (typeof q !== 'object' || q === null) throw new Error(`${at}不是对象`);
    for (const key of ['id', 'question', 'gradingFocus']) {
      if (typeof q[key] !== 'string' || !q[key].trim()) throw new Error(`${at}缺少字符串字段 ${key}`);
    }
    if (!SOURCE_MODES.includes(q.sourceMode)) throw new Error(`${at} sourceMode 非法`);
    if (!OPERATIONS.includes(q.operation)) throw new Error(`${at} operation 非法`);
    if (q.trap !== undefined && !TRAPS.includes(q.trap)) throw new Error(`${at} trap 非法`);
    if (q.needsWeb !== undefined && typeof q.needsWeb !== 'boolean') throw new Error(`${at} needsWeb 须为布尔`);
  });
  if (new Set(parsed.map(q => q.id)).size !== parsed.length) throw new Error('存在重复题号 id');
}

/** slug 只允许字母/数字（含中日文，\p{L}/\p{N} 覆盖）与 -_，杜绝路径穿越；为空落 'theme'。 */
const SLUG_RE = /^[\p{L}\p{N}_-]+$/u;

function slugify(name) {
  let slug = String(name ?? '').trim().replace(/[^\p{L}\p{N}_-]+/gu, '-').replace(/-+/g, '-').replace(/^-+|-+$/g, '');
  return slug || 'theme';
}

function assertSlug(slug) {
  if (typeof slug !== 'string' || !SLUG_RE.test(slug)) throw new Error('非法主题标识');
  return slug;
}

async function readThemeFile(slug) {
  try {
    return JSON.parse(await readFile(join(THEMES_DIR, `${slug}.json`), 'utf8'));
  } catch {
    return null;
  }
}

async function listThemes() {
  const names = (await readdir(THEMES_DIR).catch(() => [])).filter(name => name.endsWith('.json'));
  const themes = [];
  for (const name of names) {
    const slug = name.slice(0, -5);
    const data = await readThemeFile(slug);
    if (!data) continue; // 损坏文件跳过，不拖垮列表
    themes.push({
      slug,
      name: data.name,
      topicName: data.topicName,
      questionCount: Array.isArray(data.questions) ? data.questions.length : 0,
    });
  }
  themes.sort((a, b) => String(a.name).localeCompare(String(b.name), 'zh'));
  return themes;
}

/**
 * 迁移种子：主题库为空但现存 question-set.override.json 时，把它包装成第一个主题
 * 「投资与产业链分析」——让现有 16+1 题无缝变成第一个主题，不改变行为。override 也
 * 不存在时不生成任何主题（新装机场景）。
 */
async function seedDefaultThemeIfEmpty() {
  const existing = await readdir(THEMES_DIR).catch(() => []);
  if (existing.some(name => name.endsWith('.json'))) return;
  const overrideText = await readFile(join(EVALS_DIR, 'question-set.override.json'), 'utf8').catch(() => null);
  if (overrideText === null) return;
  let questions;
  try {
    questions = JSON.parse(overrideText);
    validateQuestions(questions);
  } catch {
    return; // override 本身损坏，交给 /api/questions 那边报错，这里不强行造种子
  }
  const name = '投资与产业链分析';
  const slug = slugify(name);
  await mkdir(THEMES_DIR, { recursive: true }).catch(() => {});
  await writeFile(join(THEMES_DIR, `${slug}.json`), JSON.stringify({ name, topicName: name, questions }, null, 2));
}

async function readBody(req) {
  let raw = '';
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 2_000_000) throw new Error('请求体过大');
  }
  return raw ? JSON.parse(raw) : {};
}

async function readJsonFile(path) {
  try {
    return JSON.parse(await readFile(path, 'utf8'));
  } catch {
    return null;
  }
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(body);
}

function isAppOnline(heartbeat) {
  return !!heartbeat?.at && Date.now() - new Date(heartbeat.at).getTime() < 8000;
}

function commandPending(command, ack) {
  return !!command?.id && (!ack || ack.id !== command.id || !['done', 'error'].includes(ack.state));
}

async function listRuns() {
  const names = (await readdir(EVALS_DIR).catch(() => []))
    .filter(name => RUN_FILE_RE.test(name));
  const runs = [];
  for (const name of names) {
    try {
      const full = JSON.parse(await readFile(join(EVALS_DIR, name), 'utf8'));
      runs.push({
        file: name,
        meta: full.meta,
        summary: full.summary ?? null,
        questionCount: full.results?.length ?? 0,
      });
    } catch {
      // 半写状态或损坏文件跳过，不拖垮列表。
    }
  }
  runs.sort((a, b) => String(b.meta?.startedAt || '').localeCompare(String(a.meta?.startedAt || '')));
  return runs;
}

/**
 * 按 ts 升序排好后只留最新 cap 条：trace 的截断口径统一走这里，丢的永远是**最早**的事件。
 * 就地排序（会改传入数组），返回值可能是原数组本身，也可能是尾部切片。
 */
function keepLatestEvents(events, cap) {
  events.sort((a, b) => String(a.ts).localeCompare(String(b.ts)));
  return events.length > cap ? events.slice(-cap) : events;
}

/**
 * 逐行扫 trace ndjson，按给定 filters 抽取事件——runId/questionId（评测口径，严格相等）与
 * taskId/conversationId（BEV-368 日常对话口径）可任意组合。文件粗筛沿用 text.includes(键)
 * 的做法：只要任一 filter 值出现在文件里就进入逐行解析，逐行同理；真正的相等判定在
 * JSON.parse 之后，粗筛只是性能优化，不影响正确性。
 *
 * 匹配的行全部读完再按 ts 统一排序、只留最新 cap 条——ndjson 是追加写的，早年「读满 cap 就
 * 停」的写法丢掉的恰恰是用户最想看的最新事件。因为最后统一排序，文件遍历顺序不影响结果，
 * 文件名排序只是让读取有个确定次序。
 */
async function collectTraceBy(filters, cap = 4000) {
  const needles = Object.values(filters).filter(Boolean);
  const names = (await readdir(TRACE_DIR).catch(() => []))
    .filter(name => name.endsWith('.ndjson'))
    .sort();
  let events = [];
  let truncated = false;
  for (const name of names) {
    const text = await readFile(join(TRACE_DIR, name), 'utf8').catch(() => '');
    if (needles.length && !needles.some(n => text.includes(n))) continue;
    for (const line of text.split('\n')) {
      if (!line || (needles.length && !needles.some(n => line.includes(n)))) continue;
      let record;
      try {
        record = JSON.parse(line);
      } catch {
        continue;
      }
      if (filters.runId && record.runId !== filters.runId) continue;
      if (filters.questionId && record.questionId !== filters.questionId) continue;
      if (filters.taskId && record.taskId !== filters.taskId) continue;
      if (filters.conversationId && record.conversationId !== filters.conversationId) continue;
      events.push(record);
    }
    // 极端大文件的内存兜底：涨到 cap 的两倍就地压一次，继续读后面的文件。
    if (events.length > cap * 2) {
      events = keepLatestEvents(events, cap);
      truncated = true;
    }
  }
  const kept = keepLatestEvents(events, cap);
  if (kept.length < events.length) truncated = true;
  return { events: kept, truncated };
}

/** 评测口径的既有查询：抽取指定 runId（可再按 questionId 收窄）的事件，行为不变。 */
async function collectTrace(runId, questionId, cap = 4000) {
  return collectTraceBy({ runId, questionId }, cap);
}

/**
 * 会话标题解析器：给一行 agent_conversations（id/scope_kind/scope_id）解出人类可读名。
 * 「对话」页签和研究环实验台的会话列表共用同一口径——同一个会话在两处必须同名。
 */
function conversationTitleIndex(db) {
  const projectNames = new Map(db.prepare('SELECT id, name FROM projects').all().map(r => [r.id, r.name]));
  const bookTitles = new Map(db.prepare('SELECT id, title FROM books').all().map(r => [r.id, r.title]));
  return (row) => {
    if (row.scope_kind === 'project') return projectNames.get(row.scope_id) ?? row.scope_id ?? row.id;
    if (row.scope_kind === 'book') return bookTitles.get(row.scope_id) ?? row.scope_id ?? row.id;
    // scope_kind === 'topic'：scope_id 落盘时就是主题名本身（conversationKeyFor 未产出过
    // topic: 前缀的会话，历史遗留数据靠 scope_id 直接读，见 conversationKey.ts）。
    return row.scope_id ?? row.id;
  };
}

/**
 * BEV-368：对话列表——sqlite 只读打开 agent_conversations/agent_tasks/projects/books，
 * 按 conversationId 分组任务，标题按 scope_kind 尽力解出人类可读名（取不到就落 scope_id）。
 * DB 打不开/表不存在均降级为 { conversations: [], error }，不抛出（由 /api/conversations
 * 路由直接 200 返回，不是 500——设计约束见 BEV-368 方案 §3）。
 */
async function loadConversations() {
  let db;
  try {
    const sqliteSpecifier = 'node:sqlite';
    const { DatabaseSync } = await import(/* @vite-ignore */ sqliteSpecifier);
    db = new DatabaseSync(RAG_DB_PATH, { readOnly: true });
  } catch (error) {
    return { conversations: [], error: `sqlite 打开失败：${error instanceof Error ? error.message : String(error)}` };
  }
  try {
    const convRows = db.prepare(
      'SELECT id, scope_kind, scope_id, updated_at FROM agent_conversations',
    ).all();
    const taskRows = db.prepare(
      'SELECT task_id, run_id, conversation_id, request, created_at FROM agent_tasks ORDER BY created_at ASC',
    ).all();
    const titleFor = conversationTitleIndex(db);

    const tasksByConv = new Map();
    for (const t of taskRows) {
      let userMessage = '';
      try {
        const req = JSON.parse(t.request);
        if (typeof req.userMessage === 'string') userMessage = req.userMessage.slice(0, 120);
      } catch {
        // request 损坏：仍列出该轮，只是用户消息留空。
      }
      const list = tasksByConv.get(t.conversation_id) ?? [];
      list.push({
        taskId: t.task_id,
        runId: t.run_id,
        userMessage,
        createdAt: new Date(t.created_at).toISOString(),
      });
      tasksByConv.set(t.conversation_id, list);
    }

    const conversations = convRows.map(row => {
      const tasks = tasksByConv.get(row.id) ?? [];
      const lastAt = tasks.length ? tasks[tasks.length - 1].createdAt : new Date(row.updated_at).toISOString();
      return {
        conversationId: row.id,
        scopeKind: row.scope_kind ?? null,
        title: titleFor(row),
        taskCount: tasks.length,
        lastAt,
        tasks,
      };
    });
    conversations.sort((a, b) => String(b.lastAt).localeCompare(String(a.lastAt)));
    return { conversations };
  } catch (error) {
    return { conversations: [], error: error instanceof Error ? error.message : String(error) };
  } finally {
    db.close();
  }
}

/**
 * 跑批 run 也按「一次 run = 一个对话、一题 = 一轮」映射进对话列表。
 * 跑批默认 isolation.userSessionWrites=false，不落 agent_conversations/agent_tasks，
 * 所以 sqlite 那条路查不到它——但 trace 是照落的（带 runId/questionId），
 * 于是这里直接从 run 报告构造条目，让「对话」页签成为两类 trace 的统一入口。
 *
 * 每轮的 traceQuery 决定前端拿 trace 时走哪个口径：跑批走 {runId, question}，
 * 日常对话走 {taskId}。时间戳：run 报告只有整场的 startedAt 和每题 elapsedMs，
 * 题目是顺序跑的，所以逐题累加得到估算起点，estimatedAt 标记它不是落盘实测值。
 */
async function loadEvalConversations() {
  const names = (await readdir(EVALS_DIR).catch(() => []))
    .filter(name => RUN_FILE_RE.test(name));
  const conversations = [];
  for (const name of names) {
    const full = await readJsonFile(join(EVALS_DIR, name));
    const runId = full?.meta?.runId;
    if (!runId) continue; // 半写/损坏/无 runId 的报告跳过，跟 listRuns 一个态度
    const startedMs = Date.parse(full.meta.startedAt ?? '');
    let cursor = Number.isNaN(startedMs) ? null : startedMs;
    const tasks = (full.results ?? []).map(r => {
      const at = cursor;
      if (cursor != null && Number.isFinite(r.elapsedMs)) cursor += r.elapsedMs;
      return {
        taskId: `${runId}:${r.id}`, // 仅用于前端选中态，不是落盘的 task_id
        runId,
        questionId: r.id,
        userMessage: r.question ?? '',
        createdAt: at == null ? null : new Date(at).toISOString(),
        estimatedAt: true,
        status: r.status ?? null,
        traceQuery: { runId, question: r.id },
      };
    });
    conversations.push({
      conversationId: `eval:${name}`,
      scopeKind: 'eval',
      source: 'eval',
      title: `跑批 · ${full.meta.topicName ?? '未命名主题'}`,
      subtitle: [full.meta.agentVersion, (full.meta.codeVersion ?? '').slice(0, 8)].filter(Boolean).join(' · '),
      taskCount: tasks.length,
      lastAt: full.meta.finishedAt ?? full.meta.startedAt ?? null,
      tasks,
    });
  }
  return conversations;
}

/**
 * 对话列表 = 日常对话（sqlite）+ 跑批（run 报告），按最后活动时间倒序合并。
 * 两条来源各自独立降级：sqlite 挂了不影响跑批条目照常列出，反之亦然。
 */
async function loadAllConversations() {
  const [daily, evals] = await Promise.all([
    loadConversations(),
    loadEvalConversations().catch(() => []),
  ]);
  const conversations = [
    ...daily.conversations.map(c => ({ ...c, source: c.source ?? 'daily' })),
    ...evals,
  ];
  conversations.sort((a, b) => String(b.lastAt ?? '').localeCompare(String(a.lastAt ?? '')));
  return daily.error ? { conversations, error: daily.error } : { conversations };
}

/**
 * 研究环实验台的会话列表——和「对话」页签同一个 sqlite 口径，不走 app 指令通道。
 *
 * 搬回服务端读库的理由：这里要的是数据不是代码。生产 Prompt / Tools 有版本之分（必须从
 * app 正在跑的那条分支取），会话列表没有——它只是库里的行。压在指令通道上反而有两处代价：
 * 通道一次只认一条指令，纯查询会跟「读取生产配置」抢；app 没起时列表干脆是空的。
 *
 * 但真正的动因是列表本身要能认人：光有 contract.resolvedQuestion 时，同一道题跑过几十遍
 * 的会话在下拉里长得一模一样，根本挑不出「刚才那次」。所以这里把「对话」页签已经解出来的
 * 几样一并带上——所属对话、原始用户消息、提问时间。
 *
 * 只列 contract 与 budget_limits 都齐全的行：二者任一缺失就不是可用的 v2 会话（同
 * registrySessionStore.rowToSession），列出来也只会在导入时报「找不到研究会话」。
 * DB 打不开/表不存在均降级为 { sessions: [], error }，与 /api/conversations 同一态度。
 */
async function loadResearchSessions(limit = 100) {
  let db;
  try {
    db = new DatabaseSync(RAG_DB_PATH, { readOnly: true });
  } catch (error) {
    return { sessions: [], error: `sqlite 打开失败：${error instanceof Error ? error.message : String(error)}` };
  }
  try {
    const rows = db.prepare(
      `SELECT research_session_id, task_id, conversation_id, status, contract, updated_at
         FROM agent_research_sessions
        WHERE contract IS NOT NULL AND budget_limits IS NOT NULL
        ORDER BY updated_at DESC LIMIT ?`,
    ).all(Math.max(1, Math.min(500, Math.trunc(limit) || 100)));

    const ids = rows.map(r => r.research_session_id);
    // 轮数走一条 GROUP BY（ordinal=0 即每轮的 assistant 行），不逐个拉 transcript 全文。
    const turnCounts = new Map(ids.length ? db.prepare(
      `SELECT research_session_id, COUNT(*) AS turns FROM agent_research_transcript
        WHERE research_session_id IN (${ids.map(() => '?').join(',')}) AND ordinal = 0
        GROUP BY research_session_id`,
    ).all(...ids).map(r => [r.research_session_id, r.turns]) : []);

    const taskIds = [...new Set(rows.map(r => r.task_id).filter(Boolean))];
    const taskRows = new Map(taskIds.length ? db.prepare(
      `SELECT task_id, run_id, request, created_at FROM agent_tasks
        WHERE task_id IN (${taskIds.map(() => '?').join(',')})`,
    ).all(...taskIds).map(r => [r.task_id, r]) : []);

    const titleFor = conversationTitleIndex(db);
    const convIndex = new Map(db.prepare('SELECT id, scope_kind, scope_id FROM agent_conversations')
      .all().map(row => [row.id, { title: titleFor(row), scopeKind: row.scope_kind ?? null }]));

    const sessions = rows.map(row => {
      const task = taskRows.get(row.task_id) ?? null;
      let userMessage = '';
      if (task) {
        try {
          const req = JSON.parse(task.request);
          if (typeof req.userMessage === 'string') userMessage = req.userMessage.slice(0, 200);
        } catch {
          // request 损坏：仍列出该会话，只是原始用户消息留空（还有契约问题可认）。
        }
      }
      // 跑批默认不落 agent_tasks（userSessionWrites=false），拿不到 task 就只剩契约问题。
      let contract = {};
      try { contract = JSON.parse(row.contract) ?? {}; } catch { contract = {}; }
      const conv = convIndex.get(row.conversation_id) ?? null;
      return {
        researchSessionId: row.research_session_id,
        taskId: row.task_id,
        conversationId: row.conversation_id,
        conversationTitle: conv?.title ?? row.conversation_id,
        scopeKind: conv?.scopeKind ?? null,
        status: row.status,
        question: contract.resolvedQuestion ?? '',
        sourceMode: contract.sourceConstraint?.mode ?? '',
        turnCount: turnCounts.get(row.research_session_id) ?? 0,
        userMessage,
        runId: task?.run_id ?? null,
        askedAt: task ? new Date(task.created_at).toISOString() : null,
        updatedAt: new Date(row.updated_at).toISOString(),
      };
    });
    return { sessions };
  } catch (error) {
    return { sessions: [], error: error instanceof Error ? error.message : String(error) };
  } finally {
    db.close();
  }
}

/**
 * 证据别名解析：src_N → 库里那条候选证据（snippet / 出处 / 来源类型）。
 *
 * trace 里的工具结果常常只剩一串 `src_1、src_2`——那是模型后面引用的抓手，但「引的那段
 * 到底写了什么」不在 trace 里，只在 agent_search_candidates 表里（别名即 src_{alias_ordinal}）。
 * 轨迹视图拿这份映射把别名就地展开，否则那一栏等于什么都没说。
 *
 * 与 /api/conversations 同一个降级态度：库打不开、表不存在、会话查不到，一律 200 + 空映射，
 * 不 500——别名解析是锦上添花，没有它轨迹照常能看（前端会注明「别名原文不可用」）。
 *
 * 全量原始结果表 agent_tool_traces 只保 24 小时，本端点不碰它：候选表是长期留存的那一份。
 */
function loadEvidenceAliases(researchSessionId) {
  let db;
  try {
    db = new DatabaseSync(RAG_DB_PATH, { readOnly: true });
  } catch (error) {
    return { researchSessionId, aliases: {}, error: `sqlite 打开失败：${error instanceof Error ? error.message : String(error)}` };
  }
  try {
    const rows = db.prepare(
      `SELECT candidate_ref, alias_ordinal, snippet, source_facts, source_type, citable
         FROM agent_search_candidates
        WHERE research_session_id = ?
        ORDER BY alias_ordinal ASC`,
    ).all(researchSessionId);
    const aliases = {};
    for (const row of rows) {
      let sourceFacts = {};
      try {
        sourceFacts = JSON.parse(row.source_facts) ?? {};
      } catch {
        // source_facts 损坏：仍给出摘录，只是出处留空。
      }
      aliases[`src_${row.alias_ordinal}`] = {
        candidateRef: row.candidate_ref,
        snippet: row.snippet,
        sourceFacts,
        sourceType: row.source_type,
        citable: row.citable === 1,
      };
    }
    return { researchSessionId, aliases };
  } catch (error) {
    return { researchSessionId, aliases: {}, error: error instanceof Error ? error.message : String(error) };
  } finally {
    db.close();
  }
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  try {
    if (url.pathname === '/' || url.pathname === '/index.html') {
      const html = await readFile(join(HERE, 'index.html'));
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      res.end(html);
      return;
    }
    if (url.pathname === '/api/runs') {
      sendJson(res, 200, await listRuns());
      return;
    }
    if (url.pathname === '/api/run') {
      const file = url.searchParams.get('file') ?? '';
      if (!RUN_FILE_RE.test(file)) {
        sendJson(res, 400, { error: '非法文件名' });
        return;
      }
      const text = await readFile(join(EVALS_DIR, file), 'utf8').catch(() => null);
      if (text === null) {
        sendJson(res, 404, { error: '文件不存在' });
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
      res.end(text);
      return;
    }
    if (url.pathname === '/api/agent') {
      // 执行环境聚合：心跳（app 是否在线、当前分支）+ 指令回执 + 待处理指令。
      const [heartbeat, ack, command] = await Promise.all([
        readJsonFile(join(EVALS_DIR, 'app-heartbeat.json')),
        readJsonFile(join(EVALS_DIR, 'eval-command-ack.json')),
        readJsonFile(join(EVALS_DIR, 'eval-command.json')),
      ]);
      const online = isAppOnline(heartbeat);
      sendJson(res, 200, { online, heartbeat, ack, command });
      return;
    }
    if (url.pathname === '/api/prompt-lab/command' && req.method === 'POST') {
      const body = await readBody(req);
      // 探测环 prompt-* 与研究环 research-prompt-* 共用这一条指令通道：都是「平台下发 →
      // app 执行 → 写结果文件」，只有结果落到哪个文件不同（见 /api/*-lab/result）。
      const PROMPT_ACTIONS = [
        'prompt-config', 'prompt-test',
        'research-prompt-config', 'research-prompt-test',
        'research-prompt-import',
      ];
      if (!PROMPT_ACTIONS.includes(body.action)) {
        sendJson(res, 400, { error: '非法 Prompt 实验 action' });
        return;
      }
      const [heartbeat, ack, activeCommand] = await Promise.all([
        readJsonFile(join(EVALS_DIR, 'app-heartbeat.json')),
        readJsonFile(join(EVALS_DIR, 'eval-command-ack.json')),
        readJsonFile(join(EVALS_DIR, 'eval-command.json')),
      ]);
      if (!isAppOnline(heartbeat)) {
        sendJson(res, 409, { error: 'Reading App 未运行' });
        return;
      }
      if (commandPending(activeCommand, ack)) {
        sendJson(res, 409, { error: 'App 正在执行另一条评测指令' });
        return;
      }
      if (body.params?.targetBranch !== undefined
        && (typeof body.params.targetBranch !== 'string' || !body.params.targetBranch.trim())) {
        sendJson(res, 400, { error: 'targetBranch 必须是非空分支名' });
        return;
      }
      if (body.action === 'prompt-test') {
        if (!body.params?.context || typeof body.params.context !== 'object') {
          sendJson(res, 400, { error: 'ProbeContext 必须是对象' });
          return;
        }
        if (typeof body.params?.candidatePrompt !== 'string' || !body.params.candidatePrompt.trim()) {
          sendJson(res, 400, { error: '候选 System Prompt 不能为空' });
          return;
        }
        if (!Array.isArray(body.params?.candidateTools) || body.params.candidateTools.length === 0) {
          sendJson(res, 400, { error: '候选 Tool Definitions 必须是非空数组' });
          return;
        }
      }
      if (body.action === 'research-prompt-test') {
        const input = body.params?.researchInput;
        if (!input || typeof input !== 'object') {
          sendJson(res, 400, { error: '研究环输入必须是对象' });
          return;
        }
        if (!input.contract || typeof input.contract !== 'object') {
          sendJson(res, 400, { error: '研究环输入缺少冻结契约 contract' });
          return;
        }
        if (!Array.isArray(input.turns)) {
          sendJson(res, 400, { error: '研究环输入的 turns 必须是数组' });
          return;
        }
        if (input.turnKind !== 'normal' && input.turnKind !== 'closure') {
          sendJson(res, 400, { error: "turnKind 只能是 'normal' 或 'closure'" });
          return;
        }
        if (typeof body.params?.candidatePrompt !== 'string' || !body.params.candidatePrompt.trim()) {
          sendJson(res, 400, { error: '候选 System Prompt 不能为空' });
          return;
        }
        if (!Array.isArray(body.params?.candidateTools) || body.params.candidateTools.length === 0) {
          sendJson(res, 400, { error: '候选 Tool Definitions 必须是非空数组' });
          return;
        }
      }
      if (body.action === 'research-prompt-import'
        && (typeof body.params?.researchSessionId !== 'string' || !body.params.researchSessionId.trim())) {
        sendJson(res, 400, { error: '导入研究会话需要 researchSessionId' });
        return;
      }
      const command = {
        id: randomUUID(),
        action: body.action,
        createdAt: new Date().toISOString(),
        ...(body.params ? { params: body.params } : {}),
      };
      await mkdir(EVALS_DIR, { recursive: true });
      await writeFile(join(EVALS_DIR, 'eval-command.json'), JSON.stringify(command, null, 2));
      sendJson(res, 200, { id: command.id });
      return;
    }
    if (url.pathname === '/api/prompt-lab/result') {
      const id = url.searchParams.get('id');
      if (!id) {
        sendJson(res, 400, { error: '缺少指令 id' });
        return;
      }
      const result = await readJsonFile(PROMPT_LAB_RESULT_FILE);
      if (!result || result.id !== id) {
        sendJson(res, 404, { error: '结果尚未生成' });
        return;
      }
      sendJson(res, 200, result);
      return;
    }
    if (url.pathname === '/api/research-prompt-lab/result') {
      const id = url.searchParams.get('id');
      if (!id) {
        sendJson(res, 400, { error: '缺少指令 id' });
        return;
      }
      const result = await readJsonFile(RESEARCH_PROMPT_LAB_RESULT_FILE);
      if (!result || result.id !== id) {
        sendJson(res, 404, { error: '结果尚未生成' });
        return;
      }
      sendJson(res, 200, result);
      return;
    }
    if (url.pathname === '/api/command' && req.method === 'POST') {
      const body = await readBody(req);
      if (!['start', 'stop', 'export-questions'].includes(body.action)) {
        sendJson(res, 400, { error: '非法 action' });
        return;
      }
      const command = {
        id: randomUUID(),
        action: body.action,
        createdAt: new Date().toISOString(),
        ...(body.params ? { params: body.params } : {}),
      };
      await mkdir(EVALS_DIR, { recursive: true }).catch(() => {});
      await writeFile(join(EVALS_DIR, 'eval-command.json'), JSON.stringify(command, null, 2));
      sendJson(res, 200, { id: command.id });
      return;
    }
    if (url.pathname === '/api/questions' && req.method === 'GET') {
      const text = await readFile(join(EVALS_DIR, 'question-set.override.json'), 'utf8').catch(() => null);
      if (text === null) {
        sendJson(res, 200, { missing: true, questions: [] });
        return;
      }
      try {
        const questions = JSON.parse(text);
        validateQuestions(questions);
        sendJson(res, 200, { missing: false, questions });
      } catch (error) {
        sendJson(res, 200, { missing: false, questions: [], invalid: error.message });
      }
      return;
    }
    if (url.pathname === '/api/questions' && req.method === 'POST') {
      const body = await readBody(req);
      try {
        validateQuestions(body.questions);
      } catch (error) {
        sendJson(res, 400, { error: error.message });
        return;
      }
      await mkdir(EVALS_DIR, { recursive: true }).catch(() => {});
      await writeFile(
        join(EVALS_DIR, 'question-set.override.json'),
        JSON.stringify(body.questions, null, 2),
      );
      sendJson(res, 200, { saved: body.questions.length });
      return;
    }
    if (url.pathname === '/api/themes' && req.method === 'GET') {
      // ?slug= 附加用法（非方案原文，编辑表单需要单个主题的完整题目，list 只带 questionCount）：
      // 返回该主题完整内容，找不到 404；不带 slug 时行为与方案一致。
      const slugParam = url.searchParams.get('slug');
      if (slugParam) {
        let slug;
        try {
          slug = assertSlug(slugParam);
        } catch (error) {
          sendJson(res, 400, { error: error.message });
          return;
        }
        const theme = await readThemeFile(slug);
        if (!theme) {
          sendJson(res, 404, { error: '主题不存在' });
          return;
        }
        sendJson(res, 200, { theme: { slug, ...theme } });
        return;
      }
      await seedDefaultThemeIfEmpty();
      const [themes, activeTopic] = await Promise.all([
        listThemes(),
        readJsonFile(join(EVALS_DIR, 'active-topic.json')),
      ]);
      sendJson(res, 200, { themes, activeTopicName: activeTopic?.topicName ?? null });
      return;
    }
    if (url.pathname === '/api/themes' && req.method === 'POST') {
      const body = await readBody(req);
      try {
        if (typeof body.name !== 'string' || !body.name.trim()) throw new Error('主题名 name 须为非空字符串');
        if (typeof body.topicName !== 'string' || !body.topicName.trim()) throw new Error('内容库主题 topicName 须为非空字符串');
        validateQuestions(body.questions);
      } catch (error) {
        sendJson(res, 400, { error: error.message });
        return;
      }
      const slug = slugify(body.name);
      await mkdir(THEMES_DIR, { recursive: true }).catch(() => {});
      await writeFile(
        join(THEMES_DIR, `${slug}.json`),
        JSON.stringify({ name: body.name, topicName: body.topicName, questions: body.questions }, null, 2),
      );
      sendJson(res, 200, { saved: slug });
      return;
    }
    if (url.pathname === '/api/themes' && req.method === 'DELETE') {
      let slug;
      try {
        slug = assertSlug(url.searchParams.get('slug') ?? '');
      } catch (error) {
        sendJson(res, 400, { error: error.message });
        return;
      }
      const existing = await readThemeFile(slug);
      if (!existing) {
        sendJson(res, 404, { error: '主题不存在' });
        return;
      }
      await unlink(join(THEMES_DIR, `${slug}.json`));
      sendJson(res, 200, { deleted: slug });
      return;
    }
    if (url.pathname === '/api/themes/activate' && req.method === 'POST') {
      const body = await readBody(req);
      let slug;
      try {
        slug = assertSlug(body.slug);
      } catch (error) {
        sendJson(res, 400, { error: error.message });
        return;
      }
      const theme = await readThemeFile(slug);
      if (!theme) {
        sendJson(res, 404, { error: '主题不存在' });
        return;
      }
      await mkdir(EVALS_DIR, { recursive: true }).catch(() => {});
      await writeFile(
        join(EVALS_DIR, 'question-set.override.json'),
        JSON.stringify(theme.questions, null, 2),
      );
      await writeFile(
        join(EVALS_DIR, 'active-topic.json'),
        JSON.stringify({ topicName: theme.topicName }, null, 2),
      );
      sendJson(res, 200, { activated: slug, topicName: theme.topicName, questionCount: theme.questions.length });
      return;
    }
    if (url.pathname === '/api/topics') {
      const heartbeat = await readJsonFile(join(EVALS_DIR, 'app-heartbeat.json'));
      const online = !!heartbeat?.at && Date.now() - new Date(heartbeat.at).getTime() < 15000;
      sendJson(res, 200, { topics: heartbeat?.topics ?? [], online, at: heartbeat?.at ?? null });
      return;
    }
    if (url.pathname === '/api/status') {
      const text = await readFile(join(EVALS_DIR, 'run-status.json'), 'utf8').catch(() => null);
      sendJson(res, 200, text ? JSON.parse(text) : { state: 'idle', rows: [] });
      return;
    }
    if (url.pathname === '/api/conversations') {
      sendJson(res, 200, await loadAllConversations());
      return;
    }
    if (url.pathname === '/api/evidence') {
      const researchSessionId = url.searchParams.get('researchSessionId') ?? '';
      if (!/^[\w:-]{4,128}$/.test(researchSessionId)) {
        sendJson(res, 400, { error: '缺少或非法 researchSessionId' });
        return;
      }
      sendJson(res, 200, loadEvidenceAliases(researchSessionId));
      return;
    }
    if (url.pathname === '/api/research-sessions') {
      sendJson(res, 200, await loadResearchSessions(Number(url.searchParams.get('limit')) || 100));
      return;
    }
    if (url.pathname === '/api/trace') {
      const runId = url.searchParams.get('runId') ?? '';
      if (runId) {
        // 评测口径：既有行为不变。
        if (!/^[\w-]{8,64}$/.test(runId)) {
          sendJson(res, 400, { error: '非法 runId' });
          return;
        }
        const questionId = url.searchParams.get('question') || undefined;
        sendJson(res, 200, await collectTrace(runId, questionId));
        return;
      }
      // BEV-368：日常对话口径——按 taskId 和/或 conversationId 过滤。
      const taskId = url.searchParams.get('taskId') || '';
      const conversationId = url.searchParams.get('conversationId') || '';
      if (!taskId && !conversationId) {
        sendJson(res, 400, { error: '缺少 runId 或 taskId/conversationId' });
        return;
      }
      if (taskId && !/^[\w-]{4,128}$/.test(taskId)) {
        sendJson(res, 400, { error: '非法 taskId' });
        return;
      }
      if (conversationId && !/^[\w:\-\p{L}\p{N}]{4,128}$/u.test(conversationId)) {
        sendJson(res, 400, { error: '非法 conversationId' });
        return;
      }
      sendJson(res, 200, await collectTraceBy({
        taskId: taskId || undefined,
        conversationId: conversationId || undefined,
      }));
      return;
    }
    // ── BEV-378：RAG 检索层测评 ────────────────────────────────────────────
    if (url.pathname === '/api/rag/sets') {
      sendJson(res, 200, { sets: await listRagSets(), dbPath: RAG_DB_PATH });
      return;
    }
    if (url.pathname === '/api/rag/set' && req.method === 'GET') {
      let file;
      try { file = assertRagSetFile(url.searchParams.get('file') ?? ''); }
      catch (error) { sendJson(res, 400, { error: error.message }); return; }
      const text = await readFile(join(SCRIPTS_DIR, file), 'utf8').catch(() => null);
      if (text === null) { sendJson(res, 404, { error: '题集不存在' }); return; }
      const raw = JSON.parse(text);
      sendJson(res, 200, { file, schema: detectSchema(raw), raw, normalized: normalizeSet(raw) });
      return;
    }
    if (url.pathname === '/api/rag/set' && req.method === 'POST') {
      // 保存写回 v2 题集；legacy（golden）题集只读，不接受写。
      // anchor 保存校验：语料可达时逐锚点校验存在性；verified 锚点缺失 → 拒绝保存
      //（verified 语义是「已确认存在」）；tentative/unvalidated 缺失只报告不阻塞。
      // 语料不可达 → 不阻塞保存，响应 corpusAvailable:false，由 UI 明示「未校验」。
      const body = await readBody(req);
      let file;
      try {
        file = assertRagSetFile(body.file);
        validateRagSetV2(body.set);
      } catch (error) { sendJson(res, 400, { error: error.message }); return; }
      const existingText = await readFile(join(SCRIPTS_DIR, file), 'utf8').catch(() => null);
      if (existingText !== null) {
        try {
          if (detectSchema(JSON.parse(existingText)) === 'legacy') {
            sendJson(res, 400, { error: '旧 schema 题集只读，不支持写回' });
            return;
          }
        } catch { /* 原文件损坏时允许用合法内容覆盖 */ }
      }
      const normalized = normalizeSet(body.set);
      const corpus = await tryLoadRagCorpus(normalized.topic);
      let report = null;
      if (corpus.available) {
        report = checkAnchors(normalized.questions, corpus.normTexts);
        const missingVerified = report.flatMap(q =>
          q.anchors.filter(a => a.status === 'verified' && !a.exists).map(a => `${q.id}「${a.text}」`));
        if (missingVerified.length) {
          sendJson(res, 400, { error: `verified 锚点在语料中不存在，不能保存为 verified：${missingVerified.join('；')}`, report });
          return;
        }
      }
      await writeFile(join(SCRIPTS_DIR, file), JSON.stringify(body.set, null, 2) + '\n');
      sendJson(res, 200, {
        saved: file,
        corpusAvailable: corpus.available,
        ...(corpus.available ? { poolSize: corpus.poolSize, report } : { reason: corpus.reason }),
      });
      return;
    }
    if (url.pathname === '/api/rag/validate' && req.method === 'POST') {
      const body = await readBody(req);
      let file;
      try { file = assertRagSetFile(body.file); }
      catch (error) { sendJson(res, 400, { error: error.message }); return; }
      const text = await readFile(join(SCRIPTS_DIR, file), 'utf8').catch(() => null);
      if (text === null) { sendJson(res, 404, { error: '题集不存在' }); return; }
      const set = normalizeSet(JSON.parse(text));
      const corpus = await tryLoadRagCorpus(set.topic);
      if (!corpus.available) {
        sendJson(res, 200, { corpusAvailable: false, reason: corpus.reason, dbPath: RAG_DB_PATH });
        return;
      }
      sendJson(res, 200, {
        corpusAvailable: true,
        poolSize: corpus.poolSize,
        report: checkAnchors(set.questions, corpus.normTexts),
      });
      return;
    }
    if (url.pathname === '/api/rag/promote' && req.method === 'POST') {
      // 校验通过的 tentative/unvalidated 锚点转 verified（可按题/锚点收窄，缺省全量）。
      const body = await readBody(req);
      let file;
      try { file = assertRagSetFile(body.file); }
      catch (error) { sendJson(res, 400, { error: error.message }); return; }
      const text = await readFile(join(SCRIPTS_DIR, file), 'utf8').catch(() => null);
      if (text === null) { sendJson(res, 404, { error: '题集不存在' }); return; }
      const raw = JSON.parse(text);
      if (detectSchema(raw) !== 'v2') { sendJson(res, 400, { error: '旧 schema 题集只读' }); return; }
      const corpus = await tryLoadRagCorpus(raw.topic);
      if (!corpus.available) {
        sendJson(res, 409, { error: `语料不可达，无法转正：${corpus.reason}` });
        return;
      }
      const report = new Map(checkAnchors(normalizeSet(raw).questions, corpus.normTexts)
        .map(q => [q.id, new Map(q.anchors.map(a => [a.text, a.exists]))]));
      let promoted = 0;
      const skipped = [];
      for (const q of raw.questions) {
        if (body.questionId && q.id !== body.questionId) continue;
        for (const a of q.anchors ?? []) {
          if (typeof a !== 'object' || a === null || a.status === 'verified') continue;
          if (body.anchorText && a.text !== body.anchorText) continue;
          if (report.get(q.id)?.get(a.text)) { a.status = 'verified'; promoted++; }
          else skipped.push({ id: q.id, text: a.text, reason: '语料中不存在' });
        }
      }
      if (promoted) await writeFile(join(SCRIPTS_DIR, file), JSON.stringify(raw, null, 2) + '\n');
      sendJson(res, 200, { promoted, skipped });
      return;
    }
    if (url.pathname === '/api/rag/run' && req.method === 'POST') {
      const body = await readBody(req);
      let file;
      try { file = assertRagSetFile(body.file); }
      catch (error) { sendJson(res, 400, { error: error.message }); return; }
      if (ragRunState.state === 'running') { sendJson(res, 409, { error: '已有检索评测在运行' }); return; }
      const text = await readFile(join(SCRIPTS_DIR, file), 'utf8').catch(() => null);
      if (text === null) { sendJson(res, 404, { error: '题集不存在' }); return; }
      const pipeline = body.config?.pipeline === 'legacy' ? 'legacy' : 'product'; // BEV-378 A1：默认 product
      const candidateN = Number(body.config?.candidateN);
      const config = {
        pipeline,
        candidateN: Number.isFinite(candidateN) && candidateN >= 5 && candidateN <= 200
          ? candidateN
          : (pipeline === 'product' ? 30 : 20),
        rerank: body.config?.rerank !== false,
      };
      ragRunState = { state: 'running', file, startedAt: new Date().toISOString(), config };
      void executeRagRun(file, JSON.parse(text), config);
      sendJson(res, 200, { started: file, config });
      return;
    }
    if (url.pathname === '/api/rag/status') {
      sendJson(res, 200, ragRunState);
      return;
    }
    if (url.pathname === '/api/rag/runs') {
      sendJson(res, 200, { runs: await listRagRuns() });
      return;
    }
    if (url.pathname === '/api/rag/run-result') {
      const file = url.searchParams.get('file') ?? '';
      if (!RAG_RUN_FILE_RE.test(file)) { sendJson(res, 400, { error: '非法文件名' }); return; }
      const text = await readFile(join(RAG_RUNS_DIR, file), 'utf8').catch(() => null);
      if (text === null) { sendJson(res, 404, { error: '结果不存在' }); return; }
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
      res.end(text);
      return;
    }
    // ── P0-2：Agent 质量哨兵仪表盘（BEV-378）────────────────────────────────
    if (url.pathname === '/api/agent-metrics') {
      const since = url.searchParams.get('since') || null;
      const metrics = await collectAgentMetrics({ traceDir: TRACE_DIR, since });
      sendJson(res, 200, metrics);
      return;
    }
    sendJson(res, 404, { error: 'not found' });
  } catch (error) {
    sendJson(res, 500, { error: error instanceof Error ? error.message : String(error) });
  }
});

server.listen(PORT, () => {
  console.log(`[eval-platform] http://localhost:${PORT}`);
  console.log(`[eval-platform] 数据目录：${LOGS_DIR}`);
});
