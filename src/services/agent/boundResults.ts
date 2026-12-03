/**
 * boundResults — 助手交回的结果写进主题数据（学习计划改版批 1）。
 *
 * 绑定了结果去处的对话里，助手用 submit_result 交回结果，主进程转来一条 result 事件（见 @reading/core/agent）。
 * 这里按绑定再校验一次（跨进程来的值不直接信），走主题数据同一个串行写队列（先读盘再合并）写进
 * `data[key] = { …原来的, status: 'done', result, session?, finishedAt }`。来源是 app，不出改动批注卡。
 * 同一会话交多次（改判）就覆盖成最后一次。
 */
import { validateResult, type ResultBinding } from '@reading/core/assessment';
import { MODULE_ID_RE } from '@reading/core/wikiModuleSpec';
import { updateTopicData } from '@/services/wiki/topicData';

const isObject = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

/** 绑定指向的位置能不能写：数据名合法、键不为空、主题不为空 */
export function bindingWritable(binding: ResultBinding): boolean {
  return Boolean(binding.topic) && MODULE_ID_RE.test(binding.data) && Boolean(binding.key.trim()) && binding.key !== '__proto__';
}

/**
 * 写一份交回的结果。格式不对、位置不合法时不写，返回 false（这份结果助手那边已经校验过，走到这里说明进程间被改坏了）。
 * session：交回它的会话文件，「和助手讨论」用它回到那段对话
 */
export async function writeBoundResult(
  root: string,
  binding: ResultBinding,
  value: unknown,
  session?: string | null,
): Promise<boolean> {
  if (!bindingWritable(binding)) return false;
  const checked = validateResult(binding.kind, value);
  if (!checked.ok) {
    console.warn('[submit_result] dropped a result with the wrong format:', checked.errors);
    return false;
  }
  await updateTopicData(root, binding.topic, binding.data, current => {
    const base = current ?? {};
    const prev = isObject(base[binding.key]) ? (base[binding.key] as Record<string, unknown>) : {};
    const { error: _error, ...rest } = prev;
    return {
      ...base,
      [binding.key]: {
        ...rest,
        status: 'done',
        result: checked.value ?? null,
        ...(session ? { session } : {}),
        finishedAt: Date.now(),
      },
    };
  });
  return true;
}
