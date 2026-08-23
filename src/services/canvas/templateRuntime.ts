/**
 * canvas/templateRuntime.ts — 主线程到模板 Worker 的桥（画布布局模板 · 批 1）
 *
 * 对调用方只有两个动作：`getManifest(code)` 与 `render(code, input)`，都返回 Promise。
 * Worker 懒建（第一次真要跑模板才起），起不来就**退回主线程直调引擎**——jsdom 没有
 * Worker、Tauri 里也可能因打包姿势拿不到 worker 文件，这两种情况下功能不该整块消失。
 *
 * 回退路径是同步执行用户代码：写坏了的死循环会卡住 UI。这是 Worker 不可用时的下策，
 * 不是常态；正常打包下走的一定是 Worker。
 */
import { evaluateTemplate, renderTemplate, type RenderInput, type RenderResult, type TemplateManifest } from './templateEngine';
import type { TemplateRequest, TemplateResponse } from './templateWorker';

/** 联合类型上直接 Omit 会把只在某一支上的字段（input）抹掉，得让它分配到每一支 */
type WithoutId<T> = T extends { id: number } ? Omit<T, 'id'> : never;

interface Pending {
  resolve: (value: never) => void;
  reject: (err: Error) => void;
}

/** undefined = 还没试过；null = 试过起不来，之后一律走主线程 */
let worker: Worker | null | undefined;
let seq = 0;
const pending = new Map<number, Pending>();

function ensureWorker(): Worker | null {
  if (worker !== undefined) return worker;
  if (typeof Worker === 'undefined') { worker = null; return null; }
  try {
    const w = new Worker(new URL('./templateWorker.ts', import.meta.url), { type: 'module' });
    w.onmessage = ({ data }: MessageEvent<TemplateResponse>) => {
      const slot = pending.get(data.id);
      if (!slot) return;
      pending.delete(data.id);
      if ('error' in data) slot.reject(new Error(data.error));
      else slot.resolve(('manifest' in data ? data.manifest : data.result) as never);
    };
    // Worker 整个崩了（比如模板代码把它搞挂）：在途请求全部 reject，下次调用重建一个
    w.onerror = () => {
      const slots = [...pending.values()];
      pending.clear();
      slots.forEach(s => s.reject(new Error('模板 Worker 异常退出，已回落重试')));
      w.terminate();
      worker = undefined;
    };
    worker = w;
  } catch {
    worker = null;
  }
  return worker;
}

function post<T>(req: WithoutId<TemplateRequest>, fallback: () => T): Promise<T> {
  const w = ensureWorker();
  if (!w) {
    try {
      return Promise.resolve(fallback());
    } catch (err) {
      return Promise.reject(err instanceof Error ? err : new Error(String(err)));
    }
  }
  const id = ++seq;
  return new Promise<T>((resolve, reject) => {
    pending.set(id, { resolve: resolve as Pending['resolve'], reject });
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
