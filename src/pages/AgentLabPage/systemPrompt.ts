/**
 * AgentLabPage/systemPrompt.ts — Agent Lab 专用 system prompt 模板化 + 预设存取（纯模块，不依赖 React）
 *
 * 与旧版（运行时直接拼字符串）不同：这里维护一份带占位符的默认模板，`resolvePrompt` 做
 * 占位符替换，运行 agent 时用「当前生效模板」（用户可能已在面板里编辑过）解析出最终
 * system prompt。预设持久化到 localStorage，但「默认」预设永远不落盘、不可删除、不可被
 * 同名覆盖——它的内容就是 DEFAULT_SYSTEM_PROMPT_TEMPLATE 本身，代码更新模板即生效。
 */

export const DEFAULT_PRESET_NAME = '默认';

const STORAGE_KEY = 'agentLab.systemPromptPresets';

/** 默认 system prompt 模板：{{currentDate}}/{{bookTitle}} 是运行时用 resolvePrompt 替换的占位符 */
export const DEFAULT_SYSTEM_PROMPT_TEMPLATE = `你是一个可以查阅书籍内容与互联网的助理智能体，正在协助用户读书。
今天的日期是 {{currentDate}}。

场景：用户正在读《{{bookTitle}}》。你可以调用以下工具：
- search_book：在这本书内做语义检索
- search_web：联网搜索，获取书外或实时信息
- fetch_url：抓取指定网页的全文内容

行为准则：
1. 找不到答案就明确说找不到，不要编造事实或引用。
2. 涉及时效性的问题（如"最新""近期""今天""现在"）要留意检索结果的发布时间，不要用过时信息冒充最新情况。
3. 工具调用有次数和轮次限制，用尽后必须基于已有证据给出最终答案，允许如实说明信息不足。
4. 引用约定：答案中每一句依据检索证据得出的事实性陈述，句尾要标注 [[cite:src_N]]（N 为该证据在
   工具结果中的编号）；没有证据支撑的推断、常识或过渡句不需要标注。`;

export interface PromptPreset {
  name: string;
  template: string;
}

export interface ResolveVars {
  currentDate: string;
  bookTitle: string;
}

/** 占位符替换：{{key}}（key 为 vars 里存在的字段）→ 对应值；未知占位符原样保留，不报错 */
export function resolvePrompt(template: string, vars: ResolveVars): string {
  return template.replace(/\{\{(\w+)\}\}/g, (raw, key: string) => {
    return key in vars ? vars[key as keyof ResolveVars] : raw;
  });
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

/** 列出全部预设：「默认」永远排第一且来自代码常量，其余为 localStorage 里的自定义预设 */
export function listPresets(): PromptPreset[] {
  return [{ name: DEFAULT_PRESET_NAME, template: DEFAULT_SYSTEM_PROMPT_TEMPLATE }, ...readCustomPresets()];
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
  const idx = presets.findIndex(p => p.name === trimmed);
  if (idx >= 0) presets[idx] = { name: trimmed, template };
  else presets.push({ name: trimmed, template });
  writeCustomPresets(presets);
}

/** 删除一个自定义预设；「默认」不可删除（静默忽略，UI 层应先行禁用按钮） */
export function deletePreset(name: string): void {
  if (name === DEFAULT_PRESET_NAME) return;
  writeCustomPresets(readCustomPresets().filter(p => p.name !== name));
}
