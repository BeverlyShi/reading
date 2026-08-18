/**
 * state.js — 内存状态 + localStorage 持久化 + 快照栈
 *
 * 持久化内容：当前大纲、快照栈、四段 prompt 的用户改写版、设置（含管线模式）、运行记录（Trace）。
 * 快照 = 每次运行前的一份大纲深拷贝（方案 3.3 护栏三：撤销从单槽令牌升级为大纲快照）。
 */

import { createOutline, cloneOutline } from './outline-ops.js';
import { DEFAULT_PROMPTS } from './prompts.js';
import { DEFAULT_MODE } from './pipeline.js';

const LS_KEY = 'outline-pipeline-lab/v1';
const LS_KEY_API = 'outline-pipeline-lab/apiKey';
const MAX_RUNS = 30;

const DEFAULT_SETTINGS = {
  model: 'deepseek-v4-flash',
  thinking: true,
  mock: true,
  mode: DEFAULT_MODE,
};

export const state = {
  outline: createOutline(),
  snapshots: [],
  runs: [],
  prompts: { ...DEFAULT_PROMPTS },
  settings: { ...DEFAULT_SETTINGS },
  apiKey: '',
  // 非持久化的运行时状态
  running: false,
  stage: null,
  collapsed: new Set(),
};

const listeners = new Set();

export function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function emit() {
  listeners.forEach(fn => fn());
}

export function load() {
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (raw) {
      const saved = JSON.parse(raw);
      if (saved.outline?.nodes) state.outline = saved.outline;
      if (Array.isArray(saved.snapshots)) state.snapshots = saved.snapshots;
      if (Array.isArray(saved.runs)) state.runs = saved.runs;
      if (saved.prompts) state.prompts = { ...DEFAULT_PROMPTS, ...saved.prompts };
      if (saved.settings) state.settings = { ...DEFAULT_SETTINGS, ...saved.settings };
    }
  } catch (err) {
    console.warn('[lab] 读取本地状态失败，用默认值继续', err);
  }
  state.apiKey = localStorage.getItem(LS_KEY_API) || '';
}

export function save() {
  try {
    localStorage.setItem(LS_KEY, JSON.stringify({
      outline: state.outline,
      snapshots: state.snapshots,
      runs: state.runs,
      prompts: state.prompts,
      settings: state.settings,
    }));
  } catch (err) {
    console.warn('[lab] 写入本地状态失败', err);
  }
}

export function setApiKey(key) {
  state.apiKey = key;
  localStorage.setItem(LS_KEY_API, key);
}

export function pushSnapshot(label) {
  state.snapshots.push({
    at: new Date().toISOString(),
    label,
    outline: cloneOutline(state.outline),
  });
}

export function popSnapshot() {
  const snap = state.snapshots.pop();
  if (!snap) return null;
  state.outline = snap.outline;
  save();
  emit();
  return snap;
}

export function addRun(run) {
  state.runs.unshift(run);
  if (state.runs.length > MAX_RUNS) state.runs.length = MAX_RUNS;
}

export function resetOutline() {
  pushSnapshot('清空大纲前');
  state.outline = createOutline();
  save();
  emit();
}

export function isPromptDirty() {
  return Object.keys(DEFAULT_PROMPTS).some(k => state.prompts[k] !== DEFAULT_PROMPTS[k]);
}

export function resetPrompt(key) {
  state.prompts[key] = DEFAULT_PROMPTS[key];
  save();
  emit();
}
