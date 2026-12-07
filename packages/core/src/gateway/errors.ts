/**
 * gateway/errors.ts — 网关的错误与给人看的报错文字。
 *
 * 网关不依赖界面的 i18n：报错文字由宿主经 GatewayMessages 注入（界面传 i18n.t，Node 侧用默认中文）。
 */

/** 网关里需要给人看的三句话；缺省是中文 */
export interface GatewayMessages {
  /** 没填 Key（label 是服务商名，如 DeepSeek） */
  noKey(label: string): string;
  /** 单次请求超时 */
  timeout(seconds: number): string;
  /** 流式正文空闲超时 */
  streamIdle(seconds: number): string;
}

export const DEFAULT_MESSAGES: GatewayMessages = {
  noKey: label => `未配置 ${label} API Key，请在设置中填写。`,
  timeout: seconds => `AI 请求超时（${seconds} 秒无响应），请重试`,
  streamIdle: seconds => `AI 响应中断（${seconds} 秒未收到数据），请重试`,
};

/** 未配置 Key。调用方可 instanceof 识别，保持各链路「静默跳过 / 明确报错」的既有口径 */
export class NoApiKeyError extends Error {
  readonly code = 'missing_key';
  readonly provider: string;
  constructor(providerLabel: string, message = DEFAULT_MESSAGES.noKey(providerLabel)) {
    super(message);
    this.name = 'NoApiKeyError';
    this.provider = providerLabel;
  }
}

/**
 * 识别 abort 错误：DOMException name==='AbortError'（用户主动中止）或普通 Error 的 name==='AbortError'。
 * 兼容不同运行时（浏览器 DOMException、桌面壳的 fetch 可能返回普通 Error）。区别于超时错误。
 */
export function isAbortError(e: unknown): boolean {
  if (e instanceof DOMException && e.name === 'AbortError') return true;
  if (e instanceof Error && e.name === 'AbortError') return true;
  return false;
}

/**
 * 相位层容错 catch 守卫：用户中止就立即上抛归一化后的 AbortError。
 * BEV-343：保证中止异常穿透所有容错逻辑，不被降级 catch 吞掉。
 */
export function rethrowIfAborted(err: unknown, signal: AbortSignal): void {
  if (signal.aborted || isAbortError(err)) {
    throw err instanceof Error ? err : new DOMException('Aborted', 'AbortError');
  }
}
