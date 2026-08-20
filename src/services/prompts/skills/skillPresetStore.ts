/**
 * prompts/skills/skillPresetStore.ts — skill 文本的命名预设 + 「应用到实际链路」的覆盖层
 *
 * Skill Lab 原本是纯试穿式（编辑只活在 React state 里），调好的一版没法在真实业务里跑起来
 * 看效果。这里补的是两件事：把编辑框文本存成命名预设，以及把某个预设**应用**成实际链路
 * 生效的覆盖。
 *
 * 三条设计决策：
 *  1. **纯 localStorage、同步 API**：两个生产读取点（agentSystemPrompt.outlineWorkflowOf、
 *     articleDraftService.executeWriteArticle）都在同步路径上取 skill 文本，换成 Dexie 就得
 *     把它们改成异步，代价远大于收益；这份数据也只是本机的调试痕迹，不值一次 schema。
 *  2. **覆盖是快照，不是引用**：applySkillOverride 把预设的文本原样抄进覆盖记录里，之后改名、
 *     改文本、删预设都不会动到已经生效的那一份——「实际链路现在跑的是什么」必须是确定的。
 *  3. **覆盖是过渡态**：它服务于「调完立刻在真实链路里验一版」，定稿仍应把文本写回
 *     `src/services/prompts/skills/` 的常量，让它随代码走版本历史；长期挂着覆盖等于让生产
 *     行为取决于某台机器的浏览器存储。
 *
 * 所有读写都包 try/catch：localStorage 不可用（隐私模式、配额满）或内容损坏时静默回落到
 * 「没有预设 / 没有覆盖」，绝不让生产链路因为一处调试存储抛错。
 */

/** 目前支持预设的两份 skill，与 `src/services/prompts/skills/` 下的文件一一对应。 */
export type SkillId = 'outlineExtraction' | 'articleWriting';

export interface SkillPreset {
  id: string;
  /** 用户起的名字，同名视为同一个预设（保存即覆盖） */
  name: string;
  text: string;
  savedAt: number;
}

/** 实际链路生效中的覆盖：预设内容的快照，与预设列表解耦。 */
export interface ActiveSkillOverride {
  presetName: string;
  text: string;
  appliedAt: number;
}

const presetsKey = (skillId: SkillId) => `skillPresets:${skillId}`;
const overrideKey = (skillId: SkillId) => `skillOverride:${skillId}`;

function isPreset(value: unknown): value is SkillPreset {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  return typeof v.id === 'string' && typeof v.name === 'string'
    && typeof v.text === 'string' && typeof v.savedAt === 'number';
}

function writePresets(skillId: SkillId, presets: SkillPreset[]): void {
  try {
    localStorage.setItem(presetsKey(skillId), JSON.stringify(presets));
  } catch (e) {
    console.warn('[skill] 保存 skill 预设失败:', e);
  }
}

/** 读本机存的预设（读坏一律当作「没有预设」）。 */
export function listSkillPresets(skillId: SkillId): SkillPreset[] {
  try {
    const raw = localStorage.getItem(presetsKey(skillId));
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed.filter(isPreset) : [];
  } catch {
    return [];
  }
}

/** 存一版预设。同名即覆盖（换文本、换时间，id 不变），否则新建。 */
export function saveSkillPreset(skillId: SkillId, name: string, text: string): SkillPreset {
  const presets = listSkillPresets(skillId);
  const existing = presets.find(p => p.name === name);
  const preset: SkillPreset = existing
    ? { ...existing, text, savedAt: Date.now() }
    : { id: crypto.randomUUID(), name, text, savedAt: Date.now() };
  const next = existing
    ? presets.map(p => (p.id === preset.id ? preset : p))
    : [...presets, preset];
  writePresets(skillId, next);
  return preset;
}

export function deleteSkillPreset(skillId: SkillId, presetId: string): void {
  writePresets(skillId, listSkillPresets(skillId).filter(p => p.id !== presetId));
}

/**
 * 把某个预设应用到实际链路：写入的是**快照**，之后删掉这个预设也不影响已经生效的覆盖
 * （否则「删了个预设，线上行为跟着变」是纯粹的意外）。
 */
export function applySkillOverride(skillId: SkillId, preset: SkillPreset): void {
  const override: ActiveSkillOverride = {
    presetName: preset.name,
    text: preset.text,
    appliedAt: Date.now(),
  };
  try {
    localStorage.setItem(overrideKey(skillId), JSON.stringify(override));
  } catch (e) {
    console.warn('[skill] 应用 skill 覆盖失败:', e);
  }
}

/** 撤销覆盖，实际链路回到代码里的官方默认。 */
export function clearSkillOverride(skillId: SkillId): void {
  try {
    localStorage.removeItem(overrideKey(skillId));
  } catch (e) {
    console.warn('[skill] 清除 skill 覆盖失败:', e);
  }
}

/** 当前生效的覆盖；没有覆盖或读坏都返回 null（生产链路据此回落到常量）。 */
export function getActiveSkillOverride(skillId: SkillId): ActiveSkillOverride | null {
  try {
    const raw = localStorage.getItem(overrideKey(skillId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object') return null;
    const v = parsed as Record<string, unknown>;
    if (typeof v.presetName !== 'string' || typeof v.text !== 'string' || typeof v.appliedAt !== 'number') {
      return null;
    }
    return { presetName: v.presetName, text: v.text, appliedAt: v.appliedAt };
  } catch {
    return null;
  }
}
