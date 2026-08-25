/**
 * canvas/templateWorker.ts — 模板代码的执行沙箱（画布布局模板 · 批 1）
 *
 * 用户（或 agent）写的模板代码在这里 `new Function` 求值：Worker 没有 DOM、没有
 * document.cookie、拿不到主线程的任何引用，就算代码写成死循环也只卡住这一个线程。
 * JSON 进 JSON 出——回主线程的是 manifest / placements / 皮肤文档字符串，不是函数。
 *
 * 网络能力在任何模板代码跑起来之前就被拆掉（见下）：模板是「排版函数」，不该联网，
 * 一旦能联网，一段别处拿来的代码就能把画布内容带出去。
 */
import { evaluateTemplate, renderTemplate, type RenderInput, type RenderResult, type TemplateManifest } from './templateEngine';

/**
 * 拆网线：置成 undefined 且 configurable:false，模板代码既拿不到也改不回来。
 * 逐项 try/catch——不同运行时里这些属性有的不存在、有的只读，缺一个不该让 Worker 起不来。
 */
for (const name of ['fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'caches', 'importScripts']) {
  try {
    Object.defineProperty(self, name, { value: undefined, configurable: false, writable: false });
  } catch {
    // 属性不存在或不可重定义：拦不住这一项，其余照拦（源码侧还有 import( 的静态检查兜底）
  }
}

export type TemplateRequest =
  | { id: number; kind: 'manifest'; code: string }
  | { id: number; kind: 'render'; code: string; input: RenderInput };

export type TemplateResponse =
  | { id: number; manifest: TemplateManifest }
  | { id: number; result: RenderResult }
  | { id: number; error: string };

const ctx = self as unknown as {
  onmessage: ((ev: MessageEvent<TemplateRequest>) => void) | null;
  postMessage: (msg: TemplateResponse) => void;
};

ctx.onmessage = ({ data }) => {
  try {
    if (data.kind === 'manifest') {
      ctx.postMessage({ id: data.id, manifest: evaluateTemplate(data.code).manifest });
      return;
    }
    ctx.postMessage({ id: data.id, result: renderTemplate(data.code, data.input) });
  } catch (err) {
    ctx.postMessage({ id: data.id, error: err instanceof Error ? err.message : String(err) });
  }
};
