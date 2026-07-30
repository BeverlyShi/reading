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
 *  - chat-trace/chat-trace-*.ndjson                        trace 事件（runId/questionId 关联）
 *
 * 启动：pnpm eval:platform（端口 1424，EVAL_PLATFORM_PORT 可覆盖；
 *       日志目录默认 macOS AppData，EVAL_LOGS_DIR 可覆盖）。
 */
import { createServer } from 'node:http';
import { readFile, readdir, writeFile, mkdir, unlink } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const PORT = Number(process.env.EVAL_PLATFORM_PORT || 1424);
const LOGS_DIR = process.env.EVAL_LOGS_DIR
  || join(homedir(), 'Library/Application Support/com.tauri-app.reading-sby/dev-logs');
const EVALS_DIR = join(LOGS_DIR, 'investment-coverage-evals');
const TRACE_DIR = join(LOGS_DIR, 'chat-trace');
// BEV-368：主题库——每个主题一个文件 { name, topicName, questions[] }。切主题时把
// questions 写进 question-set.override.json（格式不变），topicName 写进 active-topic.json。
const THEMES_DIR = join(EVALS_DIR, 'themes');
const HERE = dirname(fileURLToPath(import.meta.url));

/** run 文件名白名单：仅允许既定前缀+安全字符，杜绝路径穿越。 */
const RUN_FILE_RE = /^investment-coverage-[\w.-]+\.json$/;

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

/** 逐行扫 trace ndjson，抽取指定 runId（可再按 questionId 收窄）的事件。 */
async function collectTrace(runId, questionId, cap = 4000) {
  const names = (await readdir(TRACE_DIR).catch(() => []))
    .filter(name => name.endsWith('.ndjson'))
    .sort();
  const events = [];
  let truncated = false;
  for (const name of names) {
    // 快速预筛：文件里连 runId 字符串都没有就不逐行解析。
    const text = await readFile(join(TRACE_DIR, name), 'utf8').catch(() => '');
    if (!text.includes(runId)) continue;
    for (const line of text.split('\n')) {
      if (!line || !line.includes(runId)) continue;
      let record;
      try {
        record = JSON.parse(line);
      } catch {
        continue;
      }
      if (record.runId !== runId) continue;
      if (questionId && record.questionId !== questionId) continue;
      events.push(record);
      if (events.length >= cap) {
        truncated = true;
        break;
      }
    }
    if (truncated) break;
  }
  events.sort((a, b) => String(a.ts).localeCompare(String(b.ts)));
  return { events, truncated };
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
      const online = !!heartbeat?.at && Date.now() - new Date(heartbeat.at).getTime() < 8000;
      sendJson(res, 200, { online, heartbeat, ack, command });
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
    if (url.pathname === '/api/trace') {
      const runId = url.searchParams.get('runId') ?? '';
      const questionId = url.searchParams.get('question') || undefined;
      if (!/^[\w-]{8,64}$/.test(runId)) {
        sendJson(res, 400, { error: '非法 runId' });
        return;
      }
      sendJson(res, 200, await collectTrace(runId, questionId));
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
