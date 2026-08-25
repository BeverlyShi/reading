/**
 * canvas/templateRuntime.ts — 主线程到模板 Worker 的桥（画布布局模板 · 批 1）
 *
 * 对调用方只有两个动作：`getManifest(code)` 与 `render(code, input)`，都返回 Promise。
 * Worker 懒建（第一次真要跑模板才起），**起不来就直接 reject**：模板代码是别处拿来的一段
 * 程序，退回主线程执行等于把它放进有 DOM、有 localStorage、有登录态的那条线程里，
 * 死循环还会当场卡死 UI。功能少一块可以接受，沙箱破一个口子不行（fail closed）。
 *
 * 例外只有测试环境：jsdom 没有 Worker，既有用例靠主线程直调引擎跑纯逻辑，
 * 由 `__setMainThreadFallbackForTest` 显式控制，生产构建里这个开关恒为 false。
 *
 * 每个请求还有 5 秒上限：模板写成死循环时 Worker 自己不会回消息，超时就把它 terminate 掉，
 * 在途请求全部 reject，下次调用重建一个（同 onerror 的崩溃处理）。
 */
import { evaluateTemplate, renderTemplate, type RenderInput, type RenderResult, type TemplateManifest } from './templateEngine';
import type { TemplateRequest, TemplateResponse } from './templateWorker';

/** 联合类型上直接 Omit 会把只在某一支上的字段（input）抹掉，得让它分配到每一支 */
type WithoutId<T> = T extends { id: number } ? Omit<T, 'id'> : never;

interface Pending {
  resolve: (value: never) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

/** undefined = 还没试过；null = 试过起不来 */
let worker: Worker | null | undefined;
let seq = 0;
const pending = new Map<number, Pending>();

/** 单个请求的上限：模板死循环时 Worker 不会回消息，只能到点掐掉 */
const TIMEOUT_MS = 5000;

/** 只有测试环境允许主线程直调引擎（jsdom 没有 Worker），生产路径一律 fail closed */
let allowMainThreadFallback = import.meta.env.MODE === 'test';

/** 测试专用：切到 false 断言生产行为（Worker 不可用时 reject 而不是主线程执行）。 */
export function __setMainThreadFallbackForTest(value: boolean): void {
  allowMainThreadFallback = value;
}

/** 请求全灭：清空在途、掐掉定时器、扔掉这个 worker（下次调用重建）。 */
function killWorker(w: Worker, reason: string): void {
  const slots = [...pending.values()];
  pending.clear();
  slots.forEach(s => { clearTimeout(s.timer); s.reject(new Error(reason)); });
  w.terminate();
  worker = undefined;
}

function ensureWorker(): Worker | null {
  if (worker !== undefined) return worker;
  if (typeof Worker === 'undefined') { worker = null; return null; }
  try {
    const w = new Worker(new URL('./templateWorker.ts', import.meta.url), { type: 'module' });
    w.onmessage = ({ data }: MessageEvent<TemplateResponse>) => {
      const slot = pending.get(data.id);
      if (!slot) return;
      pending.delete(data.id);
      clearTimeout(slot.timer);
      if ('error' in data) slot.reject(new Error(data.error));
      else slot.resolve(('manifest' in data ? data.manifest : data.result) as never);
    };
    // Worker 整个崩了（比如模板代码把它搞挂）：在途请求全部 reject，下次调用重建一个
    w.onerror = () => { killWorker(w, '模板 Worker 异常退出，已回落重试'); };
    worker = w;
  } catch {
    worker = null;
  }
  return worker;
}

function post<T>(req: WithoutId<TemplateRequest>, fallback: () => T): Promise<T> {
  const w = ensureWorker();
  if (!w) {
    if (!allowMainThreadFallback) {
      return Promise.reject(new Error('模板运行环境不可用，已跳过模板渲染'));
    }
    try {
      return Promise.resolve(fallback());
    } catch (err) {
      return Promise.reject(err instanceof Error ? err : new Error(String(err)));
    }
  }
  const id = ++seq;
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => { killWorker(w, '模板执行超时，已终止该次渲染'); }, TIMEOUT_MS);
    pending.set(id, { resolve: resolve as Pending['resolve'], reject, timer });
    w.postMessage({ ...req, id } as TemplateRequest);
  });
}

/** 解析模板代码，拿可序列化的 manifest（名字 / 槽位模型 / 参数声明 / 初始槽位）。 */
export function getManifest(code: string): Promise<TemplateManifest> {
  return post<TemplateManifest>({ kind: 'manifest', code }, () => evaluateTemplate(code).manifest);
}

/** 跑一次完整渲染：placements + 区域尺寸 + 皮肤文档。 */
export function render(code: string, input: RenderInput = {}): Promise<RenderResult> {
  return post<RenderResult>({ kind: 'render', code, input }, () => renderTemplate(code, input));
}
