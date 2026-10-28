import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import i18n from '@/i18n';
import { isModuleState, isModuleTexts, type ModuleState, type ModuleTexts, type ModuleFormat } from '@/services/wiki/interactiveModule';
import { createModuleRuntime, MODULE_CHANNEL } from './interactiveModuleRuntime';

const EMPTY_TEXTS: ModuleTexts = {};

export function InteractiveModuleFrame({ html, format = 'html', code = '', title, state, onStateChange, texts = EMPTY_TEXTS, textEditing = false, onTextsChange, onFinishTextEditing }: {
  html: string;
  format?: ModuleFormat;
  code?: string;
  title: string;
  state: ModuleState;
  texts?: ModuleTexts;
  textEditing?: boolean;
  onTextsChange?: (texts: ModuleTexts) => void;
  /** 文字模式里按回车 / Esc：模块请求结束改文字 */
  onFinishTextEditing?: () => void;
  onStateChange?: (state: ModuleState) => void;
}) {
  const { t } = useTranslation('editor');
  const frame = useRef<HTMLIFrameElement>(null);
  const current = useRef({ state, onStateChange, texts, textEditing, onTextsChange, onFinishTextEditing });
  current.current = { state, onStateChange, texts, textEditing, onTextsChange, onFinishTextEditing };
  const session = useRef('');
  const ready = useRef(false);
  const textEchoes = useRef<ModuleTexts[]>([]);
  const canEditTexts = !!onTextsChange;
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
    textEchoes.current = [];
    const initialState = current.current.state;
    let runtime: ReturnType<typeof createModuleRuntime> | undefined;
    let active = true;
    setError('');
    setLoading(true);
    setHeight(180);
    const timeout = window.setTimeout(() => {
      setLoading(false);
      setError(i18n.t('editor:module.startTimeout'));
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
        element.contentWindow?.postMessage({ channel: MODULE_CHANNEL, token, type: 'texts', value: current.current.texts }, '*');
        element.contentWindow?.postMessage({ channel: MODULE_CHANNEL, token, type: 'textEditing', value: current.current.textEditing && !!current.current.onTextsChange }, '*');
      } else if (message.type === 'texts' && isModuleTexts(message.value)) {
        if (current.current.onTextsChange) {
          textEchoes.current.push(message.value);
          current.current.onTextsChange(message.value);
        }
      } else if (message.type === 'finishTextEditing') {
        if (current.current.textEditing) current.current.onFinishTextEditing?.();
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
      setError(cause instanceof Error ? cause.message : i18n.t('editor:module.loadFailed'));
    };
    const start = (compiled?: { code: string; css: string; runtimes: string[] }) => {
      if (!active) return;
      runtime = createModuleRuntime(format === 'react' ? '' : html, token, initialState, compiled, current.current.texts);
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

  useEffect(() => {
    if (!ready.current) return;
    // Tiptap 保留属性值引用；按对象确认，区分 A → AB → A 中两次相同文案。
    // 保存确认不回灌，否则较早快照会覆盖 iframe 中的新字符和光标。
    const echo = textEchoes.current.indexOf(texts);
    if (echo >= 0) { textEchoes.current.splice(0, echo + 1); return; }
    textEchoes.current = [];
    frame.current?.contentWindow?.postMessage({ channel: MODULE_CHANNEL, token: session.current, type: 'texts', value: texts }, '*');
  }, [texts]);

  useEffect(() => {
    if (!ready.current) return;
    frame.current?.contentWindow?.postMessage({ channel: MODULE_CHANNEL, token: session.current, type: 'textEditing', value: textEditing && canEditTexts }, '*');
  }, [textEditing, canEditTexts]);

  return (
    <div className="relative">
      {loading && <div className="px-3 py-2 text-meta text-muted-foreground" role="status">{t('module.loading')}</div>}
      {error && <div className="flex items-start gap-2 px-3 py-2 text-meta text-destructive" role="alert">
        <span className="min-w-0 flex-1 break-words">{error}</span>
        <button type="button" className="shrink-0 underline" onClick={() => setRevision(value => value + 1)}>{t('module.reload')}</button>
      </div>}
      <iframe ref={frame} title={title} sandbox="allow-scripts" referrerPolicy="no-referrer"
        className="block w-full border-0 bg-background" style={{ height }} />
    </div>
  );
}
