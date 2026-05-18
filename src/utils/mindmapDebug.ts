const DEBUG_FLAG = 'MINDMAP_DEBUG';

type DebugPayload = Record<string, unknown> | string | number | boolean | null | undefined;

function isEnabled(): boolean {
  if (!import.meta.env.DEV) return false;
  if (typeof window === 'undefined') return true;
  return window.localStorage.getItem(DEBUG_FLAG) !== '0';
}

export function createMindmapTrace(prefix = 'mindmap'): string {
  const id = crypto.randomUUID?.().slice(0, 8) ?? Math.random().toString(36).slice(2, 10);
  return `${prefix}-${id}`;
}

export function summarizeText(text: string | null | undefined, max = 240): {
  length: number;
  preview: string;
} {
  const value = text ?? '';
  if (value.length <= max) return { length: value.length, preview: value };

  const half = Math.floor((max - 24) / 2);
  return {
    length: value.length,
    preview: `${value.slice(0, half)}\n...[truncated ${value.length - half * 2} chars]...\n${value.slice(-half)}`,
  };
}

export function summarizeError(error: unknown): Record<string, unknown> {
  if (error instanceof Error) {
    return {
      name: error.name,
      message: error.message,
      stack: error.stack,
    };
  }
  return { message: String(error) };
}

export function mindmapDebug(
  traceId: string | null | undefined,
  step: string,
  payload?: DebugPayload,
): void {
  if (!isEnabled()) return;
  const label = `[mindmap][${traceId ?? 'no-trace'}] ${step}`;
  if (payload === undefined) console.log(label);
  else console.log(label, payload);
}

export function mindmapWarn(
  traceId: string | null | undefined,
  step: string,
  payload?: DebugPayload,
): void {
  if (!isEnabled()) return;
  const label = `[mindmap][${traceId ?? 'no-trace'}] ${step}`;
  if (payload === undefined) console.warn(label);
  else console.warn(label, payload);
}

export function mindmapError(
  traceId: string | null | undefined,
  step: string,
  error: unknown,
  context?: DebugPayload,
): void {
  if (!isEnabled()) return;
  console.error(`[mindmap][${traceId ?? 'no-trace'}] ${step}`, {
    error: summarizeError(error),
    context,
  });
}

if (import.meta.env.DEV && typeof window !== 'undefined') {
  (window as any).__mindmapDebug = {
    enable: () => window.localStorage.setItem(DEBUG_FLAG, '1'),
    disable: () => window.localStorage.setItem(DEBUG_FLAG, '0'),
    status: () => window.localStorage.getItem(DEBUG_FLAG) !== '0',
  };
}
