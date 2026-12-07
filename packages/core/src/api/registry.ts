/**
 * 全部操作的总表。名字 = `领域.动作`；领域即后端模块边界：
 *   pages（页面与索引）· topics（主题）· files（wiki 目录）· books / progress / search / chunks / transcribe（资料）· photos（照片集）·
 *   feeds / digests（订阅）· settings · system / jobs · models（模型网关）· tools（外部入口）· checkpoints（助手每轮检查点）· ui（反向调用）
 * 学习计划在今天的形态里就是主题里的页面与交互模块，没有单独的数据面，不单列领域；
 * 助手会话（agent_start 等）沿用 core/agent.ts 的 AgentHostRequest / WenjiEvent，不在本契约里重复。
 */
import type { Static, TSchema } from 'typebox';

import type { OpSpec } from './op.js';
import { CHECKPOINTS } from './ops/checkpoints.js';
import { FEEDS } from './ops/feeds.js';
import { FILES } from './ops/files.js';
import { LIBRARY } from './ops/library.js';
import { MODELS } from './ops/models.js';
import { PAGES } from './ops/pages.js';
import { PHOTOS } from './ops/photos.js';
import { SETTINGS_OPS } from './ops/settings.js';
import { SYSTEM } from './ops/system.js';
import { TOOLS_OPS } from './ops/tools.js';
import { TOPICS } from './ops/topics.js';
import { TRANSLATIONS } from './ops/translations.js';
import { UI_OPS } from './ops/ui.js';

/** 服务实现的操作（客户端 → 服务） */
export const SERVICE_OPS = {
  ...PAGES,
  ...TOPICS,
  ...FILES,
  ...LIBRARY,
  ...PHOTOS,
  ...TRANSLATIONS,
  ...FEEDS,
  ...SETTINGS_OPS,
  ...SYSTEM,
  ...MODELS,
  ...TOOLS_OPS,
  ...CHECKPOINTS,
} as const;

/** 界面实现的操作（服务 → 界面） */
export { UI_OPS };

export type ServiceOps = typeof SERVICE_OPS;
export type UiOps = typeof UI_OPS;
export type ServiceOpName = keyof ServiceOps;
export type UiOpName = keyof UiOps;

type AnyOps = Record<string, OpSpec>;
export type ArgsOf<Ops extends AnyOps, K extends keyof Ops> = Static<Ops[K]['args']>;
export type ResultOf<Ops extends AnyOps, K extends keyof Ops> = Static<Ops[K]['result']>;
/** 流式操作每片的类型；不是流式操作为 never */
export type ChunkOf<Ops extends AnyOps, K extends keyof Ops> = Ops[K] extends { chunk: infer C extends TSchema } ? Static<C> : never;

export function isServiceOp(op: string): op is ServiceOpName {
  return Object.hasOwn(SERVICE_OPS, op);
}
/** 是不是流式操作（服务端据此给处理函数 emit） */
export function isStreamOp(op: string): boolean {
  return isServiceOp(op) && (SERVICE_OPS as Record<string, OpSpec>)[op].chunk !== undefined;
}
export function isUiOp(op: string): op is UiOpName {
  return Object.hasOwn(UI_OPS, op);
}
