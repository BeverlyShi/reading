import { useEffect, useRef, useState } from 'react';
import { isModuleState, type ModuleState, type ModuleFormat } from '@/services/wiki/interactiveModule';
import { createModuleRuntime, MODULE_CHANNEL } from './interactiveModuleRuntime';

export function InteractiveModuleFrame({ html, format = 'html', code = '', title, state, onStateChange }: {
  html: string;
  format?: ModuleFormat;
  code?: string;
  title: string;
  state: ModuleState;
  onStateChange?: (state: ModuleState) => void;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const current = useRef({ state, onStateChange });
  current.current = { state, onStateChange };
  const session = useRef('');
  const ready = useRef(false);
  const [height, setHeight] = useState(180);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    const element = frame.current;
    if (!element) return;
    const token = crypto.randomUUID();
    session.current = token;
    ready.current = false;
    const initialState = current.current.state;
    let runtime: ReturnType<typeof createModuleRuntime> | undefined;
    let active = true;
    setError('');
    setLoading(true);
    setHeight(180);
    const timeout = window.setTimeout(() => {
      setLoading(false);
      setError('模块未能启动，请检查代码或重新加载');
    }, 8000);
    const receive = (event: MessageEvent) => {
      const message = event.data;
      if (event.source !== element.contentWindow || message?.channel !== MODULE_CHANNEL || message?.token !== token) return;
      if (message.type === 'ready') {
        window.clearTimeout(timeout);
        setLoading(false);
        ready.current = true;
        if (JSON.stringify(current.current.state) !== JSON.stringify(initialState)) {
          element.contentWindow?.postMessage({ channel: MODULE_CHANNEL, token, type: 'state', value: current.current.state }, '*');
        }
      } else if (message.type === 'state' && isModuleState(message.value)) {
        if (JSON.stringify(message.value) !== JSON.stringify(current.current.state)) current.current.onStateChange?.(message.value);
      } else if (message.type === 'height' && typeof message.value === 'number' && Number.isFinite(message.value)) {
        setHeight(Math.max(80, Math.min(1200, Math.ceil(message.value))));
      } else if (message.type === 'error') {
        window.clearTimeout(timeout);
        setLoading(false);
        setError(String(message.value).slice(0, 300));
      }
    };
    window.addEventListener('message', receive);
    const failed = (cause: unknown) => {
      if (!active) return;
      window.clearTimeout(timeout);
      ready.current = false;
      setLoading(false);
      setError(cause instanceof Error ? cause.message : '模块加载失败');
    };
    const start = (compiled?: { code: string; css: string }) => {
      if (!active) return;
      runtime = createModuleRuntime(format === 'react' ? '' : html, token, initialState, compiled);
      element.src = runtime.url;
    };
    if (format === 'react') {
      void import('./reactModuleCompiler').then(module => module.compileReactModule(code)).then(start).catch(failed);
    } else {
      try { start(); } catch (cause) { failed(cause); }
    }
    return () => {
      active = false;
      window.clearTimeout(timeout);
      ready.current = false;
      window.removeEventListener('message', receive);
      element.removeAttribute('src');
      runtime?.dispose();
    };
  }, [html, format, code, revision]);

  // 撤销、重做与外部恢复也要同步到模块；不能每次保存状态都重载 iframe。
  useEffect(() => {
    if (!ready.current) return;
    frame.current?.contentWindow?.postMessage({ channel: MODULE_CHANNEL, token: session.current, type: 'state', value: state }, '*');
  }, [state]);

  return (
    <div className="relative">
      {loading && <div className="px-3 py-2 text-xs text-muted-foreground" role="status">正在加载模块…</div>}
      {error && <div className="flex items-start gap-2 px-3 py-2 text-xs text-destructive" role="alert">
        <span className="min-w-0 flex-1 break-words">{error}</span>
        <button type="button" className="shrink-0 underline" onClick={() => setRevision(value => value + 1)}>重新加载</button>
      </div>}
      <iframe ref={frame} title={title} sandbox="allow-scripts" referrerPolicy="no-referrer"
        className="block w-full border-0 bg-white" style={{ height }} />
    </div>
  );
}
