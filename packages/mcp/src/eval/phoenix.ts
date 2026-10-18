/**
 * phoenix.ts — 把一遍的 trace 导出到本机 Arize Phoenix（OTLP + OpenInference 语义约定）。
 *
 * 两段：
 * - `buildSpanTree(trace)`：纯函数，EvalEvent 流 → 一棵带起止时间与属性的节点树；
 *   `buildJudgeAnnotation(spanId, verdict)`：判定结果 → Phoenix span annotation 的请求体。单测只测这两个。
 * - `exportTraceToPhoenix(trace, opts)`：把节点树翻成 OTel span 推上去，flush 完再把判定挂到根 span。
 *
 * span 结构：一遍 = 根 span（AGENT）→ 每轮一个 CHAIN（`turn N`）→ 轮内先一个 LLM（模型这一次说话：
 * 文字 / 思考），再按顺序每次工具调用一个 TOOL。token 只记在根 span（trace.usage 是整遍合计，
 * 不按轮拆）。时间都是 EvalEvent 的 t（毫秒）：轮从上一轮 turn_end（第一轮从 startedAt）开始，
 * 到本轮 turn_end 结束；LLM 到本轮第一条模型产出 / 工具调用为止；工具从 tool_call 到 tool_result。
 *
 * Phoenix 不可达或推送出错：打一行警告，返回 false，绝不抛——跑批不能因为它失败。
 */

import { ROOT_CONTEXT, SpanStatusCode, trace as otelTrace, type Context } from '@opentelemetry/api';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-proto';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { BasicTracerProvider, BatchSpanProcessor, type SpanExporter } from '@opentelemetry/sdk-trace-base';
import {
  OpenInferenceSpanKind,
  SEMRESATTRS_PROJECT_NAME,
  SemanticConventions as SC,
} from '@arizeai/openinference-semantic-conventions';

import type { EvalEvent, EvalTrace, Verdict } from './trace.js';

export const DEFAULT_PHOENIX_URL = 'http://127.0.0.1:6006';
export const DEFAULT_PHOENIX_PROJECT = 'reading-tool-eval';

export type SpanAttrs = Record<string, string | number | boolean>;

export interface SpanNode {
  name: string;
  kind: OpenInferenceSpanKind;
  startMs: number;
  endMs: number;
  attributes: SpanAttrs;
  /** 有值 = status ERROR，值是错误说明 */
  error?: string;
  children: SpanNode[];
}

const ABORT_TEXT: Record<string, string> = {
  max_turns: '轮数到上限被中止',
  timeout: '超时被中止',
  error: '出错中止',
};

function json(value: unknown): string {
  return JSON.stringify(value ?? null);
}

/** 一轮的 LLM + TOOL 子节点；轮的起止由调用方给 */
function turnChildren(events: EvalEvent[], start: number, end: number, modelName: string): SpanNode[] {
  const texts: string[] = [];
  const thinking: string[] = [];
  let llmEnd: number | undefined;
  const tools: SpanNode[] = [];
  const openTools = new Map<string, SpanNode>();

  for (const e of events) {
    if (e.type === 'assistant_text' || e.type === 'assistant_thinking') {
      (e.type === 'assistant_text' ? texts : thinking).push(e.text);
      llmEnd ??= e.t;
    } else if (e.type === 'tool_call') {
      llmEnd ??= e.t;
      const node: SpanNode = {
        name: e.tool,
        kind: OpenInferenceSpanKind.TOOL,
        startMs: e.t,
        endMs: end,
        attributes: {
          [SC.OPENINFERENCE_SPAN_KIND]: OpenInferenceSpanKind.TOOL,
          [SC.TOOL_NAME]: e.tool,
          [SC.TOOL_PARAMETERS]: json(e.args),
          [SC.INPUT_VALUE]: json(e.args),
          [SC.INPUT_MIME_TYPE]: 'application/json',
        },
        error: '没有返回（这一遍被中止）',
        children: [],
      };
      tools.push(node);
      openTools.set(e.toolCallId, node);
    } else if (e.type === 'tool_result') {
      const node = openTools.get(e.toolCallId);
      if (!node) continue;
      openTools.delete(e.toolCallId);
      node.endMs = Math.max(node.startMs, e.t);
      node.attributes[SC.OUTPUT_VALUE] = e.text;
      node.attributes[SC.OUTPUT_MIME_TYPE] = 'text/plain';
      if (e.isError) node.error = e.text.slice(0, 200) || '工具报错';
      else delete node.error;
    }
  }

  const llmAttrs: SpanAttrs = {
    [SC.OPENINFERENCE_SPAN_KIND]: OpenInferenceSpanKind.LLM,
    [SC.LLM_MODEL_NAME]: modelName,
  };
  if (texts.length) {
    llmAttrs[SC.OUTPUT_VALUE] = texts.join('\n\n');
    llmAttrs[SC.OUTPUT_MIME_TYPE] = 'text/plain';
  }
  if (thinking.length) llmAttrs[SC.METADATA] = json({ thinking: thinking.join('\n\n') });
  const llm: SpanNode = {
    name: 'llm',
    kind: OpenInferenceSpanKind.LLM,
    startMs: start,
    endMs: llmEnd ?? end,
    attributes: llmAttrs,
    children: [],
  };
  return [llm, ...tools];
}

/**
 * 事件 → span 树（纯函数）。轮以 turn_end 切分；最后一个 turn_end 之后若还有模型产出 / 工具调用
 * （中途被中止的那一轮），单独成一轮，结束于 endedAt。aborted 事件不成 span，记成根 span 的 ERROR。
 */
export function buildSpanTree(trace: EvalTrace): SpanNode {
  const modelName = `${trace.model.provider}/${trace.model.id}`;
  const turns: SpanNode[] = [];
  let bucket: EvalEvent[] = [];
  let turnStart = trace.startedAt;
  let aborted: Extract<EvalEvent, { type: 'aborted' }> | undefined;

  const closeTurn = (n: number, end: number) => {
    const endMs = Math.max(turnStart, end);
    turns.push({
      name: `turn ${n}`,
      kind: OpenInferenceSpanKind.CHAIN,
      startMs: turnStart,
      endMs,
      attributes: { [SC.OPENINFERENCE_SPAN_KIND]: OpenInferenceSpanKind.CHAIN },
      children: turnChildren(bucket, turnStart, endMs, modelName),
    });
    bucket = [];
    turnStart = endMs;
  };

  for (const e of trace.events) {
    if (e.type === 'turn_end') closeTurn(e.turn, e.t);
    else if (e.type === 'aborted') aborted ??= e;
    else bucket.push(e);
  }
  if (bucket.length) closeTurn(turns.length + 1, trace.endedAt);

  const lastText = [...trace.events].reverse().find(e => e.type === 'assistant_text');
  const { usage, verdict } = trace;
  const attributes: SpanAttrs = {
    [SC.OPENINFERENCE_SPAN_KIND]: OpenInferenceSpanKind.AGENT,
    [SC.INPUT_VALUE]: trace.prompt,
    [SC.INPUT_MIME_TYPE]: 'text/plain',
    [SC.SESSION_ID]: `${trace.runId}/${trace.caseId}/${trace.attempt}`,
    [SC.LLM_MODEL_NAME]: modelName,
    [SC.LLM_TOKEN_COUNT_PROMPT]: usage.input,
    [SC.LLM_TOKEN_COUNT_COMPLETION]: usage.output,
    [SC.LLM_TOKEN_COUNT_TOTAL]: usage.input + usage.output,
    'eval.layout': trace.layout ?? 'mcp',
    [SC.METADATA]: json({
      runId: trace.runId,
      caseId: trace.caseId,
      attempt: trace.attempt,
      model: trace.model,
      writeMode: trace.writeMode,
      layout: trace.layout ?? 'mcp',
      pass: verdict.pass,
      reasons: verdict.reasons,
    }),
  };
  if (lastText?.type === 'assistant_text') {
    attributes[SC.OUTPUT_VALUE] = lastText.text;
    attributes[SC.OUTPUT_MIME_TYPE] = 'text/plain';
  }
  const root: SpanNode = {
    name: `${trace.caseId} #${trace.attempt}`,
    kind: OpenInferenceSpanKind.AGENT,
    startMs: trace.startedAt,
    endMs: Math.max(trace.startedAt, trace.endedAt),
    attributes,
    children: turns,
  };
  if (aborted) {
    const label = ABORT_TEXT[aborted.reason] ?? aborted.reason;
    root.error = aborted.detail ? `${label}：${aborted.detail}` : label;
  }
  return root;
}

export interface SpanAnnotationBody {
  data: Array<{
    span_id: string;
    name: string;
    annotator_kind: 'CODE';
    result: { label: 'pass' | 'fail'; score: 0 | 1; explanation: string | null };
  }>;
}

/** 判定 → Phoenix `POST /v1/span_annotations` 的请求体（纯函数） */
export function buildJudgeAnnotation(spanId: string, verdict: Verdict): SpanAnnotationBody {
  return {
    data: [{
      span_id: spanId,
      name: 'judge',
      annotator_kind: 'CODE',
      result: {
        label: verdict.pass ? 'pass' : 'fail',
        score: verdict.pass ? 1 : 0,
        explanation: verdict.reasons.length ? verdict.reasons.join('；') : null,
      },
    }],
  };
}

export interface PhoenixOptions {
  url: string;
  project: string;
}

const warn = (message: string) => process.stderr.write(`⚠ Phoenix：${message}\n`);

function baseUrl(url: string): string {
  return url.replace(/\/+$/, '');
}

/** 能连上就算可达（任何 HTTP 响应都行），2 秒超时 */
async function reachable(url: string): Promise<boolean> {
  try {
    await fetch(`${url}/v1/projects`, { signal: AbortSignal.timeout(2000) });
    return true;
  } catch {
    return false;
  }
}

/** 节点树翻成 OTel span，返回根 span 的 hex id */
function emit(provider: BasicTracerProvider, root: SpanNode): string {
  const tracer = provider.getTracer('reading-eval');
  const walk = (node: SpanNode, parent: Context): string => {
    const span = tracer.startSpan(node.name, { startTime: node.startMs, attributes: node.attributes }, parent);
    if (node.error) span.setStatus({ code: SpanStatusCode.ERROR, message: node.error });
    const ctx = otelTrace.setSpan(parent, span);
    for (const child of node.children) walk(child, ctx);
    span.end(node.endMs);
    return span.spanContext().spanId;
  };
  return walk(root, ROOT_CONTEXT);
}

/** span 入库是异步的，刚 flush 完挂 annotation 可能 404，退避重试几次 */
async function postAnnotation(url: string, body: SpanAnnotationBody): Promise<void> {
  let last = '';
  for (let i = 0; i < 6; i += 1) {
    const res = await fetch(`${url}/v1/span_annotations?sync=true`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(5000),
    });
    if (res.ok) return;
    last = `HTTP ${res.status} ${(await res.text()).slice(0, 200)}`;
    if (res.status !== 404) break;
    await new Promise(r => setTimeout(r, 300 * (i + 1)));
  }
  throw new Error(`判定挂不上：${last}`);
}

/**
 * 推一棵节点树到 Phoenix；annotate 给了就在根 span 上挂一条标注（评测台挂判定）。
 * 成功返回 true；不可达 / 出错打一行警告返回 false，不抛。app 内置助手每轮的 trace 也走这里。
 */
export async function exportSpanTreeToPhoenix(
  root: SpanNode,
  opts: PhoenixOptions,
  annotate?: (spanId: string) => SpanAnnotationBody,
): Promise<boolean> {
  const url = baseUrl(opts.url);
  if (!(await reachable(url))) {
    warn(`连不上 ${url}，跳过导出（起 Phoenix：uvx --from arize-phoenix phoenix serve）`);
    return false;
  }
  const exporter = new OTLPTraceExporter({ url: `${url}/v1/traces`, timeoutMillis: 10_000 });
  // 整棵树攒成一批推：逐个 span 推（SimpleSpanProcessor）同时最多 30 个在路上，超过就报
  // 「Concurrent export limit reached」，长一点的一轮（工具调得多）整轮推不上去。
  // 导出失败 SDK 只回给回调、不抛：这里记下来，flush 完自己抛，调用方才知道没推上
  let failure: string | null = null;
  const reporting: SpanExporter = {
    export: (spans, done) => exporter.export(spans, result => {
      if (result.code !== 0) failure = result.error?.message ?? '导出失败';
      done(result);
    }),
    shutdown: () => exporter.shutdown(),
    forceFlush: () => exporter.forceFlush(),
  };
  const provider = new BasicTracerProvider({
    resource: resourceFromAttributes({
      'service.name': opts.project,
      [SEMRESATTRS_PROJECT_NAME]: opts.project,
    }),
    spanProcessors: [new BatchSpanProcessor(reporting, { maxExportBatchSize: 4096, maxQueueSize: 8192, scheduledDelayMillis: 50 })],
  });
  try {
    const spanId = emit(provider, root);
    await provider.forceFlush();
    if (failure) throw new Error(failure);
    if (annotate) await postAnnotation(url, annotate(spanId));
    return true;
  } catch (e) {
    warn(`${root.name} 导出失败：${e instanceof Error ? e.message : String(e)}`);
    return false;
  } finally {
    await provider.shutdown().catch(() => {});
  }
}

/** 推一遍 trace + 判定到 Phoenix。成功返回 true；不可达 / 出错打一行警告返回 false，不抛 */
export function exportTraceToPhoenix(trace: EvalTrace, opts: PhoenixOptions): Promise<boolean> {
  return exportSpanTreeToPhoenix(buildSpanTree(trace), opts, spanId => buildJudgeAnnotation(spanId, trace.verdict));
}
