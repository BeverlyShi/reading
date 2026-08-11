/**
 * AgentLabPage/systemPrompt.ts — 【dev-only】Lab 的 prompt 预设存取（纯模块，不依赖 React）
 *
 * 默认模板不再由 Lab 自己维护：直接用生产模板（`agent/agentSystemPrompt.ts` 的
 * `AGENT_SYSTEM_PROMPT_TEMPLATE`），占位符解析也走生产的 `buildAgentSystemPrompt`——
 * Lab 编辑的就是生产 prompt，测评结论才能直接落回生产。本文件只剩「预设持久化」这一件
 * Lab 专属的事：预设存 localStorage，「默认」预设永远不落盘、不可删除、不可被同名覆盖，
 * 它的内容就是生产模板本身，改代码即生效。
 */

import { AGENT_SYSTEM_PROMPT_TEMPLATE } from '@/services/agentV2/agent/agentSystemPrompt';
import { fnv1a } from '@/services/agentV2/research/actionId';

export const DEFAULT_PRESET_NAME = '默认';

const STORAGE_KEY = 'agentLab.systemPromptPresets';

/** 「默认」预设的模板 = 生产模板（占位符含义见 agentSystemPrompt.ts 的 AgentPromptVars） */
export const DEFAULT_SYSTEM_PROMPT_TEMPLATE = AGENT_SYSTEM_PROMPT_TEMPLATE;

export interface PromptPreset {
  name: string;
  template: string;
  /**
   * 另存时的生产模板哈希。自定义预设都是「从某一版生产模板改出来的」，生产模板后来改了
   * （加了新占位符、改了行为准则），旧预设不会自动跟上——测评结论就会指着一份早已不存在的
   * 基线。存下基线哈希，列表里才判得出 stale。旧数据没有这个字段，一律不判 stale。
   */
  baseTemplateHash?: string;
  /** listPresets 现算：baseTemplateHash 与当前生产模板对不上即 true（默认预设恒缺省） */
  stale?: boolean;
}

/** 当前生产模板的哈希，另存与 stale 判定共用一把尺子 */
export function productionTemplateHash(): string {
  return fnv1a(AGENT_SYSTEM_PROMPT_TEMPLATE);
}

/** 从 localStorage 读自定义预设列表；容错解析失败/格式不对，并过滤掉误存的「默认」同名项 */
function readCustomPresets(): PromptPreset[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (p): p is PromptPreset =>
        !!p && typeof p === 'object' && typeof (p as PromptPreset).name === 'string' &&
        typeof (p as PromptPreset).template === 'string' && (p as PromptPreset).name !== DEFAULT_PRESET_NAME,
    );
  } catch {
    return [];
  }
}

function writeCustomPresets(presets: PromptPreset[]): void {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(presets));
}

/**
 * 列出全部预设：「默认」永远排第一且来自生产模板常量（它就是生产模板，永不 stale），
 * 其余为 localStorage 里的自定义预设，逐条现算 stale。
 */
export function listPresets(): PromptPreset[] {
  const current = productionTemplateHash();
  return [
    { name: DEFAULT_PRESET_NAME, template: DEFAULT_SYSTEM_PROMPT_TEMPLATE },
    ...readCustomPresets().map(preset => ({
      ...preset,
      stale: preset.baseTemplateHash !== undefined && preset.baseTemplateHash !== current,
    })),
  ];
}

/** 按名字取单个预设（含「默认」） */
export function getPreset(name: string): PromptPreset | undefined {
  return listPresets().find(p => p.name === name);
}

/** 保存/覆盖一个自定义预设；名字为空白或等于「默认」时忽略（默认预设不可被另存覆盖） */
export function savePreset(name: string, template: string): void {
  const trimmed = name.trim();
  if (!trimmed || trimmed === DEFAULT_PRESET_NAME) return;
  const presets = readCustomPresets();
  const entry: PromptPreset = { name: trimmed, template, baseTemplateHash: productionTemplateHash() };
  const idx = presets.findIndex(p => p.name === trimmed);
  if (idx >= 0) presets[idx] = entry;
  else presets.push(entry);
  writeCustomPresets(presets);
}

/** 删除一个自定义预设；「默认」不可删除（静默忽略，UI 层应先行禁用按钮） */
export function deletePreset(name: string): void {
  if (name === DEFAULT_PRESET_NAME) return;
  writeCustomPresets(readCustomPresets().filter(p => p.name !== name));
}
