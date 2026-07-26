/**
 * research/parse.ts — 模型输出的解析原语（BEV-363）
 *
 * planValidation 与 decisionValidation 各写过一份 fail / record / str / strArray，
 * 谓词还与 protocol/validation.ts 的那份开始漂移。这里收成一份：谓词取自
 * protocol/primitives.ts（唯一真值），本模块只负责两件协议层不做的事——
 *
 *  1. 抛错时带上各自的协议名（'ResearchPlan' / 'ResearchSupervisorDecision'），
 *     错误信息要能直接回喂给模型做修复重试；
 *  2. **返回 trim 过的值**。读的是模型原始输出，`" q1 "` 与 `"q1"` 必须是同一个
 *     questionId，否则评估对不上问题、去重也失效。协议断言层刻意不 trim（见 primitives.ts）。
 */

import {
  ProtocolValidationError,
  isJsonRecord,
  isNonEmptyString,
  isStringArray,
  type JsonRecord,
} from '../protocol';

/**
 * 注意 `fail` 的取用方式：TS 只对「函数声明」或「带显式类型标注的 const」做
 * never 返回值的控制流收窄。直接解构成 `const { fail } = parserFor(...)` 会让
 * 所有 `if (!x) fail(...)` 之后的收窄全部失效，编译器立刻抱怨 x 可能为 undefined。
 * 各调用方按 planValidation.ts 顶部那种写法取：
 *
 *   const parser = parserFor('X');
 *   const fail: (detail: string) => never = parser.fail;
 */
export interface Parser {
  fail(detail: string): never;
  record(value: unknown, field: string): JsonRecord;
  /** 非空字符串，返回值已 trim */
  str(value: unknown, field: string): string;
  strArray(value: unknown, field: string): string[];
  /** undefined / null 视为「没给」，其余按 str 处理 */
  optionalStr(value: unknown, field: string): string | undefined;
}

/** 绑定一个协议名，产出该协议专用的一组解析原语 */
export function parserFor(protocol: string): Parser {
  const fail = (detail: string): never => {
    throw new ProtocolValidationError(protocol, detail);
  };
  const str = (value: unknown, field: string): string => {
    if (!isNonEmptyString(value)) fail(`${field} must be a non-empty string`);
    return (value as string).trim();
  };
  return {
    fail,
    str,
    record(value, field) {
      if (!isJsonRecord(value)) fail(`${field} must be an object`);
      return value as JsonRecord;
    },
    strArray(value, field) {
      if (!isStringArray(value)) fail(`${field} must be a string array`);
      return value as string[];
    },
    optionalStr(value, field) {
      return value === undefined || value === null ? undefined : str(value, field);
    },
  };
}
