/**
 * ui-trace.js — Tab 3：按运行分组的完整 trace
 *
 * 每阶段六节：请求 messages / 思考过程 / 原始输出 / 解析后 JSON / 裁决与执行 / 耗时与用量。
 * 解析失败与 API 报错原样展示，不做任何美化——这是这个实验台存在的理由。
 */

import { el, clear, fmtTime } from './dom.js';

function sec(title, body, cls = '', open = false) {
  const d = el('details', { class: `trace-sec ${cls}`.trim() }, [
    el('summary', { text: title }),
    typeof body === 'string' ? el('pre', { text: body }) : body,
  ]);
  d.open = open;
  return d;
}

function usageText(stage) {
  const u = stage.usage || {};
  const parts = [`耗时 ${stage.ms ?? 0} ms`];
  if (u.prompt_tokens !== undefined) parts.push(`in ${u.prompt_tokens}`);
  if (u.completion_tokens !== undefined) parts.push(`out ${u.completion_tokens}`);
  if (u.total_tokens) parts.push(`total ${u.total_tokens}`);
  if (u.prompt_cache_hit_tokens !== undefined) parts.push(`cache_hit ${u.prompt_cache_hit_tokens}`);
  if (stage.mocked) parts.push('（Mock，用量为估算值）');
  return parts.join(' · ');
}

function verdictList(lines) {
  if (!lines || lines.length === 0) return null;
  return el('ul', { class: 'verdict-list' }, lines.map(l => el('li', { text: l })));
}

function stageView(stage) {
  const statText = stage.key === 'apply' ? '代码侧执行，不调模型'
    : stage.skipped ? '未调用模型'
      : usageText(stage);
  const head = el('div', { class: 'trace-stage-head' }, [
    el('span', { text: stage.label }),
    el('span', { class: 'stat', text: statText }),
  ]);

  const parts = [head];

  if (stage.skipped) {
    parts.push(el('div', { class: 'skip-note', text: stage.skipReason }));
    parts.push(verdictList(stage.verdict));
    return el('div', { class: 'trace-stage' }, parts);
  }

  if (stage.key === 'apply') {
    parts.push(verdictList(stage.verdict));
    return el('div', { class: 'trace-stage' }, parts);
  }

  parts.push(sec('① 请求 messages', el('div', {}, [
    el('pre', { text: `[system]\n${stage.system}` }),
    el('pre', { text: `[user]\n${stage.user}` }),
    stage.payload ? el('pre', { text: `[请求体（不含 messages）]\n${JSON.stringify({ ...stage.payload, messages: `…${stage.payload.messages?.length ?? 0} 条，见上` }, null, 2)}` }) : null,
  ])));

  parts.push(sec(
    `② 思考过程（reasoning_content${stage.reasoning ? `，${stage.reasoning.length} 字` : '：无'}）`,
    stage.reasoning || '（本次响应没有 reasoning_content——关掉思考模式时正常）',
    'think',
    !!stage.reasoning,
  ));

  parts.push(sec('③ 模型原始输出', stage.raw || '（空）'));

  if (stage.parseError) {
    parts.push(sec('④ 解析后 JSON — 解析失败', stage.parseError, 'err', true));
  } else {
    parts.push(sec('④ 解析后 JSON', stage.parsed ? JSON.stringify(stage.parsed, null, 2) : '（无）'));
  }

  if (stage.apiError) {
    parts.push(sec('⚠ API 错误 / 告警', stage.apiError, 'err', true));
  }

  const verdicts = verdictList(stage.verdict);
  if (verdicts) {
    parts.push(sec('⑤ 本阶段裁决与代码侧执行', verdicts, '', true));
  }

  parts.push(el('div', { class: 'muted', style: 'margin-top:6px' }, [`⑥ ${usageText(stage)}`]));

  return el('div', { class: 'trace-stage' }, parts);
}

export function renderTrace(container, runs) {
  clear(container);
  if (runs.length === 0) {
    container.append(el('div', { class: 'empty-hint', text: '还没有运行记录。去工作台跑一次。' }));
    return;
  }
  runs.forEach((run, i) => {
    const d = el('details', { class: `trace-run${run.failed ? ' failed' : ''}`, id: `trace-${run.id}` }, [
      el('summary', {}, [
        el('b', { text: `#${runs.length - i}` }),
        // 老记录没有 mode 字段，那时只有三阶段一种模式
        el('span', {
          class: 'mode-badge',
          text: run.mode === 'single' ? '单' : '三',
          title: run.mode === 'single' ? '单阶段模式（提炼+定位合成一次调用）' : '三阶段模式（提炼 / 定位 / 融合）',
        }),
        el('span', { text: fmtTime(run.at) }),
        el('span', { text: run.materialExcerpt }),
        el('span', { class: 'trace-run-meta', text: `${run.summary || '—'} · ${run.model}${run.thinking ? ' · 思考开' : ''}${run.mock ? ' · Mock' : ''}` }),
      ]),
      ...run.stages.map(stageView),
    ]);
    d.open = i === 0;
    container.append(d);
  });
}

export function focusRun(container, runId) {
  const node = container.querySelector(`#trace-${CSS.escape(runId)}`);
  if (!node) return;
  node.open = true;
  node.scrollIntoView({ behavior: 'smooth', block: 'start' });
}
