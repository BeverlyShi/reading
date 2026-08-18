/**
 * app.js — 装配：顶栏设置、tab 切换、运行按钮、三个视图的刷新
 *
 * 渲染策略：大纲/画布/运行列表跟着 state 每次变更全量重画（数据量小，够用）；
 * prompt 编辑器只在进入 tab / 恢复默认时重画，避免打字时光标被重置。
 * 管线模式（单阶段/三阶段）只影响运行编排与左栏指示灯，其余功能两种模式共用。
 */

import { state, load, save, emit, subscribe, setApiKey, pushSnapshot, popSnapshot, addRun, resetOutline, isPromptDirty, resetPrompt } from './state.js';
import { renameNode, countNodes, rootsOf } from './outline-ops.js';
import { renderOutline } from './ui-outline.js';
import { renderCanvas } from './ui-canvas.js';
import { renderTrace, focusRun } from './ui-trace.js';
import { renderPrompts } from './ui-prompts.js';
import { runByMode, PIPELINE_MODES, STAGE_LABEL } from './pipeline.js';
import { SAMPLES } from './samples.js';
import { el, fmtTime } from './dom.js';

const $ = sel => document.querySelector(sel);

const els = {
  brandSub: $('#brand-sub'),
  modeSeg: $('#mode-seg'),
  stageList: $('#stage-list'),
  apikey: $('#in-apikey'),
  model: $('#in-model'),
  modelCustom: $('#in-model-custom'),
  thinking: $('#in-thinking'),
  mock: $('#in-mock'),
  undo: $('#btn-undo'),
  undoCount: $('#undo-count'),
  clear: $('#btn-clear'),
  tabs: $('#tabs'),
  promptDot: $('#prompt-dot'),
  traceCount: $('#trace-count'),
  material: $('#in-material'),
  samples: $('#sample-buttons'),
  run: $('#btn-run'),
  runMessage: $('#run-message'),
  runList: $('#run-list'),
  outline: $('#outline-view'),
  outlineStat: $('#outline-stat'),
  canvas: $('#canvas-view'),
  promptEditors: $('#prompt-editors'),
  trace: $('#trace-view'),
  toast: $('#toast'),
};

let activeTab = 'workbench';

/* ── 管线模式 ─────────────────────────────────────── */

function currentMode() {
  return PIPELINE_MODES.find(m => m.key === state.settings.mode) || PIPELINE_MODES[0];
}

function renderModeSeg() {
  els.modeSeg.replaceChildren(...PIPELINE_MODES.map(m => el('button', {
    class: `seg-btn${m.key === currentMode().key ? ' seg-active' : ''}`,
    text: m.label,
    title: m.hint,
    onclick: () => setMode(m.key),
  })));
  els.brandSub.textContent = currentMode().flow;
}

function renderStageList() {
  els.stageList.replaceChildren(...currentMode().stages.map(key => el('div', {
    class: 'stage-item',
    'data-stage': key,
  }, [el('span', { class: 'stage-dot' }), STAGE_LABEL[key]])));
}

function setMode(key) {
  if (state.running || state.settings.mode === key) return;
  state.settings.mode = key;
  save();
  renderModeSeg();
  renderStageList();
  message(`已切到「${currentMode().label}」：${currentMode().hint}`);
}

/* ── 渲染 ─────────────────────────────────────────── */

const outlineCtx = {
  collapsed: state.collapsed,
  rerender: () => renderViews(),
  onRename: (id, title) => {
    renameNode(state.outline, id, title);
    save();
    emit();
  },
};

function renderViews() {
  renderOutline(els.outline, state.outline, outlineCtx);
  renderCanvas(els.canvas, state.outline);
  els.outlineStat.textContent = `${rootsOf(state.outline).length} 岛 / ${countNodes(state.outline)} 节点`;
  els.undoCount.textContent = String(state.snapshots.length);
  els.undo.disabled = state.snapshots.length === 0 || state.running;
  els.traceCount.textContent = String(state.runs.length);
  els.promptDot.classList.toggle('hidden', !isPromptDirty());
  renderRunList();
  if (activeTab === 'trace') renderTrace(els.trace, state.runs);
}

function renderRunList() {
  els.runList.replaceChildren();
  if (state.runs.length === 0) {
    els.runList.append(el('div', { class: 'muted', text: '还没有运行。' }));
    return;
  }
  state.runs.forEach((run, i) => {
    els.runList.append(el('div', {
      class: `run-item${run.failed ? ' failed' : ''}`,
      onclick: () => { switchTab('trace'); focusRun(els.trace, run.id); },
      title: '查看这次运行的 Trace',
    }, [
      el('div', { class: 'run-head' }, [
        el('span', { text: `#${state.runs.length - i}` }),
        el('span', { text: fmtTime(run.at) }),
      ]),
      el('div', { class: 'run-body', text: run.summary || '（无）' }),
      el('div', { class: 'muted', text: run.materialExcerpt }),
    ]));
  });
}

/* ── tab ──────────────────────────────────────────── */

function switchTab(name) {
  activeTab = name;
  document.querySelectorAll('.tab').forEach(t => t.classList.toggle('tab-active', t.dataset.tab === name));
  document.querySelectorAll('.tab-panel').forEach(p => p.classList.toggle('hidden', p.dataset.panel !== name));
  if (name === 'prompts') renderPromptTab();
  if (name === 'trace') renderTrace(els.trace, state.runs);
}

function renderPromptTab() {
  renderPrompts(els.promptEditors, state.prompts, {
    onChange: (key, value) => {
      state.prompts[key] = value;
      save();
      els.promptDot.classList.toggle('hidden', !isPromptDirty());
    },
    onReset: key => {
      resetPrompt(key);
      renderPromptTab();
    },
  });
}

/* ── 运行状态与提示 ───────────────────────────────── */

function setStage(key, cls) {
  const item = document.querySelector(`.stage-item[data-stage="${key}"]`);
  if (item) item.className = `stage-item${cls ? ` ${cls}` : ''}`;
}

function resetStages() {
  currentMode().stages.forEach(k => setStage(k, ''));
}

function message(text, isError = false) {
  els.runMessage.textContent = text;
  els.runMessage.classList.toggle('error', isError);
}

let toastTimer = null;
function toast(text, action) {
  els.toast.replaceChildren(el('span', { text }));
  if (action) {
    els.toast.append(el('a', { text: action.label, onclick: action.onClick }));
  }
  els.toast.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => els.toast.classList.add('hidden'), 6000);
}

/* ── 运行 ─────────────────────────────────────────── */

async function run() {
  if (state.running) return;
  const material = els.material.value.trim();
  if (!material) { message('原料是空的。', true); return; }
  if (!state.settings.mock && !state.apiKey) { message('真实模式需要填 API Key（或打开 Mock 模式）。', true); return; }

  state.running = true;
  els.run.disabled = true;
  resetStages();
  message('运行中…');
  pushSnapshot(`第 ${state.runs.length + 1} 次运行前`);

  let result;
  try {
    result = await runByMode(state.settings.mode, {
      outline: state.outline,
      material,
      prompts: state.prompts,
      settings: { ...state.settings, apiKey: state.apiKey },
      onStage: (key, phase) => setStage(key, phase === 'start' ? 'active' : 'done'),
    });
  } catch (err) {
    state.snapshots.pop();
    state.running = false;
    els.run.disabled = false;
    message(`运行异常：${err.message}`, true);
    console.error(err);
    return;
  }

  state.outline = result.outline;
  addRun(result.run);
  // 未调用模型的阶段在指示灯上标成灰
  result.run.stages.forEach(s => { if (s.skipped) setStage(s.key, 'skip'); });

  state.running = false;
  els.run.disabled = false;
  if (result.run.failed) {
    state.snapshots.pop(); // 失败不改大纲，快照也不留
    message(result.run.summary, true);
    toast('运行失败，Trace 里有完整报错', { label: '查看 Trace', onClick: () => { switchTab('trace'); focusRun(els.trace, result.run.id); } });
  } else {
    message(result.run.summary);
    toast(`完成：${result.run.summary}`, { label: '查看 Trace', onClick: () => { switchTab('trace'); focusRun(els.trace, result.run.id); } });
  }
  save();
  emit();
}

/* ── 顶栏绑定 ─────────────────────────────────────── */

function bindTopbar() {
  els.apikey.value = state.apiKey;
  els.apikey.addEventListener('input', () => setApiKey(els.apikey.value.trim()));

  const known = ['deepseek-v4-flash', 'deepseek-v4-pro'];
  const syncModelInputs = () => {
    const custom = !known.includes(state.settings.model);
    els.model.value = custom ? '__custom__' : state.settings.model;
    els.modelCustom.classList.toggle('hidden', !custom);
    if (custom) els.modelCustom.value = state.settings.model;
  };
  syncModelInputs();
  els.model.addEventListener('change', () => {
    if (els.model.value === '__custom__') {
      els.modelCustom.classList.remove('hidden');
      state.settings.model = els.modelCustom.value.trim() || 'deepseek-v4-flash';
    } else {
      els.modelCustom.classList.add('hidden');
      state.settings.model = els.model.value;
    }
    save();
  });
  els.modelCustom.addEventListener('input', () => {
    state.settings.model = els.modelCustom.value.trim();
    save();
  });

  els.thinking.checked = state.settings.thinking;
  els.thinking.addEventListener('change', () => {
    state.settings.thinking = els.thinking.checked;
    save();
    message(state.settings.thinking
      ? '思考模式开：不传 temperature / response_format，JSON 由 prompt 约束 + 前端宽松解析。'
      : '思考模式关：按 deepseek.ts 约定传 temperature=0 + response_format=json_object。');
  });

  els.mock.checked = state.settings.mock;
  els.mock.addEventListener('change', () => {
    state.settings.mock = els.mock.checked;
    save();
    message(state.settings.mock ? 'Mock 模式：不调 API，用内置假响应跑通链路。' : '真实模式：调 DeepSeek，注意额度。');
  });

  els.undo.addEventListener('click', () => {
    const snap = popSnapshot();
    if (!snap) return;
    message(`已回退到「${snap.label}」的状态`);
  });

  els.clear.addEventListener('click', () => {
    resetOutline();
    message('大纲已清空（清空前的状态也进了快照，可回退）。');
  });

  els.tabs.addEventListener('click', e => {
    const tab = e.target.closest('.tab');
    if (tab) switchTab(tab.dataset.tab);
  });

  els.run.addEventListener('click', run);
}

function bindSamples() {
  SAMPLES.forEach(s => {
    els.samples.append(el('button', {
      class: 'btn sample-btn',
      onclick: () => {
        els.material.value = s.material;
        message(`已填入示例：${s.hint}`);
      },
    }, [
      el('span', { text: s.label }),
      el('small', { text: s.hint }),
    ]));
  });
}

/* ── 启动 ─────────────────────────────────────────── */

load();
renderModeSeg();
renderStageList();
bindTopbar();
bindSamples();
subscribe(renderViews);
renderViews();
