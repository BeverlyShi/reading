/**
 * 一个操作的声明。命令（command）会改数据并产生变更批次；查询（query）只读、可缓存、可重试。
 */
import type { TSchema } from 'typebox';

import type { ChangeEntity } from './changes.js';
import type { Origin } from './protocol.js';

export interface OpSpec<A extends TSchema = TSchema, R extends TSchema = TSchema> {
  kind: 'query' | 'command';
  summary: string;
  args: A;
  result: R;
  /**
   * 谁能调。默认：查询 = 所有客户端；命令 = ui / agent / service。
   * 外部客户端（mcp / relay）原则上只调 tools.*：工具带着给模型的规则与确认流程，裸命令不带。
   */
  callers: readonly Origin[];
  /**
   * 跨存储的原子命令（同时动 SQLite 与 wiki 文件，或动多个文件）：要么全部生效，要么全部不生效。
   * 实现方（任务 6 起）先写意图日志再执行，崩溃后下次启动按日志补完或回滚；
   * 对调用方的承诺：成功 = 全部生效；抛错 = 什么都没变（或已被回滚）。不会返回「做了一半」。
   * 批量命令（参数是一组对象的）原子性按单项算，结局逐项返回。
   */
  atomic?: true;
  /** 长任务：立即返回（结果里带 jobId），进度与结局走 job 变更 */
  job?: true;
  /** 这个命令可能产生哪些实体的变更（文档用，也供测试核对） */
  emits?: readonly ChangeEntity[];
  /**
   * 流式操作：处理过程中服务先推若干 chunk 消息（同一请求 id，形状见这里），最后照常回一个 reply。
   * 客户端经 CallOptions.onChunk 收；没给 onChunk 的调用方只拿最终结果。取消照常走 cancel。
   */
  chunk?: TSchema;
}

const ALL: readonly Origin[] = ['ui', 'agent', 'mcp', 'relay', 'service', 'watcher'];
const WRITERS: readonly Origin[] = ['ui', 'agent', 'service'];

type Extra = Partial<Pick<OpSpec, 'callers' | 'atomic' | 'job' | 'emits' | 'chunk'>>;

/** 流式操作保留 chunk 的具体 schema 类型（ChunkOf 靠它推导每片的类型） */
type WithChunk<E> = E extends { chunk: infer C extends TSchema } ? { chunk: C } : unknown;

export const query = <A extends TSchema, R extends TSchema, E extends Extra = Extra>(summary: string, args: A, result: R, extra: E = {} as E) =>
  ({ kind: 'query', summary, args, result, callers: ALL, ...extra }) as OpSpec<A, R> & WithChunk<E>;

export const command = <A extends TSchema, R extends TSchema, E extends Extra = Extra>(summary: string, args: A, result: R, extra: E = {} as E) =>
  ({ kind: 'command', summary, args, result, callers: WRITERS, ...extra }) as OpSpec<A, R> & WithChunk<E>;
