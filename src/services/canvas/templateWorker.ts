/**
 * canvas/templateWorker.ts — 模板代码的执行沙箱（画布布局模板 · 批 1）
 *
 * 用户（或 agent）写的模板代码在这里 `new Function` 求值：Worker 没有 DOM、没有
 * document.cookie、拿不到主线程的任何引用，就算代码写成死循环也只卡住这一个线程。
 * JSON 进 JSON 出——回主线程的是 manifest / placements / 皮肤文档字符串，不是函数。
 */
import { evaluateTemplate, renderTemplate, type RenderInput, type RenderResult, type TemplateManifest } from './templateEngine';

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
