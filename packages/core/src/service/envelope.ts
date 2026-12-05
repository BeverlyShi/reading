/** 桥上的调用结果「信封」：contextBridge 传异常只留 message，所以把成败和错误形状装进普通对象 */
import { ApiError, type ApiErrorShape } from '../api/protocol.js';

export type Envelope = { ok: true; result: unknown } | { ok: false; error: ApiErrorShape };

/** 预加载脚本那一侧：把 promise 包成信封 */
export async function toEnvelope(p: Promise<unknown>): Promise<Envelope> {
  try {
    return { ok: true, result: await p };
  } catch (e) {
    const err = e instanceof ApiError ? e : new ApiError('internal', e instanceof Error ? e.message : String(e));
    return { ok: false, error: err.toShape() };
  }
}
