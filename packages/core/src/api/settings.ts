/**
 * 类型化的设置表：取代各服务自己 `SELECT value FROM settings WHERE key = ...` 再各自解析。
 *
 * - 值一律是 JSON 值（服务负责与 settings 表里的文本互转），读到的值不合 schema 按「没设过」处理（返回 null）。
 * - 固定键在 SETTINGS 里登记；带参数的键（每本书、每个 wiki 根一份）在 SETTING_FAMILIES 里按前缀登记，
 *   完整键 = `${前缀}:${参数}`。没登记的键 settings.* 一律拒绝（invalid_args）——新增设置先在这里登记（minor 升级）。
 * - 归属规则：后端或助手要读的、要跟着数据走的进 settings；纯界面的视图状态（侧栏开合、面板宽、标签页）留在 localStorage，不进契约。
 * - API Key 不在这里，走钥匙串（keychain）。
 */
import { Type, type Static, type TSchema } from 'typebox';

import { Millis, UiLanguage } from './schema.js';

const Json = Type.Unknown();

export const SETTINGS = {
  wiki_root: Type.String({ minLength: 1 }),
  ui_language: UiLanguage,
  reader_font_family: Type.String(),
  reader_font_size: Type.Number({ minimum: 8, maximum: 64 }),
  reader_placement: Json,
  library_group_mode: Type.Union([Type.Literal('grouped'), Type.Literal('flat')]),
  library_collapsed_topics: Type.Array(Type.String()),
  rerank_thresholds: Type.Object({ tHigh: Type.Number(), tLow: Type.Number() }),
  web_rerank_thresholds: Type.Object({ tHigh: Type.Number(), tLow: Type.Number() }),
  daily_goal_minutes: Type.Integer({ minimum: 0 }),
  agent_model: Type.String({ minLength: 1 }),
  chat_panel_width: Type.Number({ minimum: 0 }),
  right_panel_width: Type.Number({ minimum: 0 }),
  wiki_graph_layout_v5: Json,
  wiki_graph_groups_v1: Json,
  /** 转写后是否让模型清洗（今天在 localStorage 的 transcribe.cleanup，后端要读，迁进来） */
  transcribe_cleanup: Type.Boolean(),
  /** RSSHub 实例地址（rsshub:// 订阅源拉取时用；定时拉取在服务里跑，今天在 localStorage 的 inbox.rsshubInstance 迁进来） */
  rsshub_instance: Type.String({ minLength: 1 }),
} as const satisfies Record<string, TSchema>;

/** 带参数的键：前缀 → 值 schema。参数（bookId、wiki 根路径等）由前缀的说明定义 */
export const SETTING_FAMILIES = {
  /** 参数 = bookId；值 = 转写播放位置（毫秒） */
  transcript_pos: Millis,
  /** 参数 = 内置应用 / 交互模块 id；值 = 授予的权限 */
  module_grant: Type.Array(Type.String()),
  module_topic_grant: Type.Array(Type.String()),
} as const satisfies Record<string, TSchema>;

/**
 * 一次性数据修复的「做过了」标记（book_texts_backfilled:<root>、wiki_layout_v2_done:<root> 等）不进这里：
 * 任务 10 把内容迁移搬进服务、改成按版本号跑之后，这类标记由迁移器自己管，不对客户端开放。
 */

export type SettingKey = keyof typeof SETTINGS;
export type SettingFamily = keyof typeof SETTING_FAMILIES;
export type SettingValue<K extends SettingKey> = Static<(typeof SETTINGS)[K]>;
export type FamilyValue<F extends SettingFamily> = Static<(typeof SETTING_FAMILIES)[F]>;

/** 完整键对应的值 schema；没登记返回 null */
export function settingSchema(key: string): TSchema | null {
  if (Object.hasOwn(SETTINGS, key)) return SETTINGS[key as SettingKey];
  const i = key.indexOf(':');
  if (i > 0) {
    const prefix = key.slice(0, i);
    if (Object.hasOwn(SETTING_FAMILIES, prefix) && key.length > i + 1) return SETTING_FAMILIES[prefix as SettingFamily];
  }
  return null;
}

export const familyKey = (family: SettingFamily, param: string) => `${family}:${param}`;
