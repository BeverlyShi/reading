/**
 * 线协议：客户端（界面、内置助手、本地 MCP、云端中转）与知识库服务之间的消息信封。
 *
 * 与传输无关：同一套信封既能走 MessagePort（界面 ↔ 服务直连，主进程只在启动时撮合、转交端口，
 * 不转发每条消息），也能在同一进程里直接调用（过渡期的进程内适配器），还能包进 HTTP / 中转帧。
 *
 * 一条连接的生命周期：
 *   1. 客户端发 Hello（带编译时的 API_VERSION 与客户端角色）；服务回 HelloAck 或 version_mismatch 错误后断开。
 *   2. 客户端发 Request，服务回同 id 的 Reply；客户端可发 Cancel 取消进行中的请求（服务尽力而为，回 cancelled）。
 *      流式操作（OpSpec.chunk，1.1.0 起）在 Reply 之前先推若干同 id 的 Chunk。
 *   3. 服务随时推 Changes（变更批次，见 changes.ts）。
 *   4. 服务可以反向发 Request 给「界面」角色的客户端，只限 ops/ui.ts 里的操作（界面才有的能力）。
 *
 * 发起方（origin）由服务按连接认定（主进程转交端口时就定了角色），不信任消息里的自报。
 */
import { Type, type Static } from 'typebox';

export const ORIGINS = [
  /** app 界面（含界面里的交互模块） */
  'ui',
  /** 内置助手（utilityProcess） */
  'agent',
  /** 本地 MCP（Claude 桌面版经本地端口） */
  'mcp',
  /** 云端中转 */
  'relay',
  /** 文件监听：用户在 Finder / 别的编辑器里改的 */
  'watcher',
  /** 服务自己（定时任务、迁移、索引） */
  'service',
] as const;
export type Origin = (typeof ORIGINS)[number];
export const Origin = Type.Unsafe<Origin>(Type.Union(ORIGINS.map((o) => Type.Literal(o))));

export const API_ERROR_CODES = [
  /** 参数没过 schema 校验；details.errors 是校验错误列表 */
  'invalid_args',
  /** 服务不认识这个操作名（客户端比服务新，或拼错） */
  'unknown_op',
  /** 握手版本不兼容 */
  'version_mismatch',
  /** 这个角色不许调这个操作（例如外部客户端调 ui.* 或 system.*） */
  'forbidden',
  'not_found',
  /** 目标已存在（建页撞名且不允许自动加后缀、建文件夹路径被占） */
  'already_exists',
  /** 写入时 baseHash 与当前内容不符：别人先改了。details 带 { hash, version } 供客户端合并或提示 */
  'conflict',
  /** 前置条件不满足（文件夹不空且没给 withContents、没选 wiki 目录、缺 API Key 等）；details.reason 说明 */
  'precondition_failed',
  /** 依赖暂时不可用（服务还在启动 / 迁移中、网络不通）；可重试 */
  'unavailable',
  'timeout',
  'cancelled',
  'internal',
] as const;
export type ApiErrorCode = (typeof API_ERROR_CODES)[number];
export const ApiErrorCode = Type.Unsafe<ApiErrorCode>(Type.Union(API_ERROR_CODES.map((c) => Type.Literal(c))));

export const ApiErrorShape = Type.Object({
  code: ApiErrorCode,
  message: Type.String(),
  details: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
});
export type ApiErrorShape = Static<typeof ApiErrorShape>;

/** 客户端拿到的错误：带 code，可以按 code 分支，不要解析 message */
export class ApiError extends Error {
  readonly code: ApiErrorCode;
  readonly details?: Record<string, unknown>;
  constructor(code: ApiErrorCode, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.details = details;
  }
  toShape(): ApiErrorShape {
    return this.details === undefined
      ? { code: this.code, message: this.message }
      : { code: this.code, message: this.message, details: this.details };
  }
  static from(shape: ApiErrorShape): ApiError {
    return new ApiError(shape.code, shape.message, shape.details);
  }
}

export const Hello = Type.Object({
  type: Type.Literal('hello'),
  apiVersion: Type.String(),
  /** 客户端自报的角色，仅作诊断；以服务按连接认定的为准 */
  client: Origin,
});
export type Hello = Static<typeof Hello>;

export const HelloAck = Type.Object({
  type: Type.Literal('hello-ack'),
  apiVersion: Type.String(),
  /** 服务当前的变更序号：客户端先拉快照、再从这个序号之后接变更 */
  seq: Type.Integer({ minimum: 0 }),
  /** 服务实例 id：服务重启后变化，客户端据此整体重拉 */
  instance: Type.String(),
});
export type HelloAck = Static<typeof HelloAck>;

export const Request = Type.Object({
  type: Type.Literal('request'),
  /** 连接内唯一（双向各自编号） */
  id: Type.Integer(),
  op: Type.String(),
  args: Type.Unknown(),
});
export type Request = Static<typeof Request>;

export const Reply = Type.Union([
  Type.Object({ type: Type.Literal('reply'), id: Type.Integer(), ok: Type.Literal(true), result: Type.Unknown() }),
  Type.Object({ type: Type.Literal('reply'), id: Type.Integer(), ok: Type.Literal(false), error: ApiErrorShape }),
]);
export type Reply = Static<typeof Reply>;

export const Cancel = Type.Object({ type: Type.Literal('cancel'), id: Type.Integer() });
export type Cancel = Static<typeof Cancel>;

/** 流式操作的一片（1.1.0 起）：同一请求 id，在最终 Reply 之前推；data 的形状见该操作的 OpSpec.chunk */
export const Chunk = Type.Object({ type: Type.Literal('chunk'), id: Type.Integer(), data: Type.Unknown() });
export type Chunk = Static<typeof Chunk>;
