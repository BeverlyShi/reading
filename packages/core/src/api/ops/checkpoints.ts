/**
 * checkpoints — 内置助手每轮检查点（架构 v2 · W3）。
 *
 * 助手一轮开始调 begin：服务把工作区现状提交一次当基线，开始记这一轮助手动到的文件（经服务的写入、bash 之后的对账）；
 * 这一轮里助手的写入不再一条一提交。一轮结束调 end：动到的文件合成一个提交（「助手：」+ 用户那句前 40 字），
 * 记下每个文件收尾时的指纹与挪动。界面「撤销这一轮」调 undo：逐文件核对还是助手写完的样子才恢复成基线那版，
 * 被改过的列出来（force 里点名的照样恢复），挪动按反方向挪回；撤销本身也是一个检查点，可以再撤销。
 */
import { Type } from 'typebox';

import { command } from '../op.js';
import { Id, Rel } from '../schema.js';

const RelMoveT = Type.Object({ from: Rel, to: Rel });

export const CHECKPOINTS = {
  'checkpoints.begin': command(
    '1.8.0：助手一轮开始：提交现状当基线、开始记这一轮动到的文件。没有 git 历史时 undoable 为 false（照常干活，只是撤销不了）',
    Type.Object({
      sessionId: Type.Optional(Type.String()),
      /** 用户那句（提交说明取前 40 字） */
      prompt: Type.String(),
    }),
    Type.Object({ id: Id, undoable: Type.Boolean() }),
    { callers: ['agent'] },
  ),
  'checkpoints.end': command(
    '1.8.0：助手一轮结束：动到的文件合成一个提交，记下收尾时的指纹。files = 这一轮实际改了的文件（没改就是空，界面不出撤销）',
    Type.Object({ id: Id }),
    Type.Object({
      id: Id,
      commit: Type.Union([Type.String(), Type.Null()]),
      files: Type.Array(Rel),
      moves: Type.Array(RelMoveT),
      undoable: Type.Boolean(),
    }),
    { callers: ['agent'] },
  ),
  'checkpoints.undo': command(
    '1.8.0：撤销一个检查点：还是助手写完的样子的文件恢复成这一轮之前那版，挪动挪回；之后又被改过的列进 conflicts 不动' +
      '（force 里点名的照样恢复）。撤销本身记成新检查点 undoId，可以再撤销',
    Type.Object({ id: Id, force: Type.Optional(Type.Array(Rel)) }),
    Type.Object({
      restored: Type.Array(Rel),
      conflicts: Type.Array(Type.Object({
        rel: Rel,
        /** changed = 之后又被改过；binary = 不是文本，恢复不了；not_in_history = 不在版本历史里（原文文件），找不回 */
        reason: Type.Union([Type.Literal('changed'), Type.Literal('binary'), Type.Literal('not_in_history')]),
      })),
      undoId: Type.Union([Id, Type.Null()]),
    }),
    { callers: ['ui'], atomic: true, emits: ['entry', 'page', 'backlinks', 'topic', 'book'] },
  ),
} as const;
