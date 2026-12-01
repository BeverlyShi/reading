import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import i18n from '@/i18n';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { isModuleState, isModuleTexts, type ModulePermission, type ModuleState, type ModuleTexts, type ModuleFormat } from '@/services/wiki/interactiveModule';
import { createModuleCaller, type ModuleCallContext, type ModulePermissionRequest } from '@/services/wiki/moduleActions';
import { hasModuleGrant, moduleGrantKey } from '@/services/wiki/modulePermissions';
import { subscribeTopicData } from '@/services/wiki/topicData';
import { useWikiStore } from '@/stores/wikiStore';
import { createModuleRuntime, MODULE_CHANNEL } from './interactiveModuleRuntime';

const EMPTY_TEXTS: ModuleTexts = {};
const NO_PERMISSIONS: readonly ModulePermission[] = [];
const NOOP = () => {};
/** iframe 高度的上下限：上限只防失控（学习路线这类长模块要放得下） */
const MIN_HEIGHT = 80;
const MAX_HEIGHT = 8000;

interface PendingAsk extends ModulePermissionRequest {
  resolve: (allowed: boolean) => void;
}

export function InteractiveModuleFrame({ html, format = 'html', code = '', title, state, onStateChange, texts = EMPTY_TEXTS, textEditing = false, onTextsChange, onFinishTextEditing,
  page = '', topic = null, moduleId = null, permissions = NO_PERMISSIONS, readOnly = false, onOpenPage = NOOP }: {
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
  /** 模块所在页面的 rel */
  page?: string;
  /** 页面所属的主题目录；不在主题里为 null（要权限的动作一律拒绝） */
  topic?: string | null;
  /** 围栏里的模块编号 */
  moduleId?: string | null;
  /** 围栏里声明的权限 */
  permissions?: readonly ModulePermission[];
  /** 页面只读：写动作拒绝 */
  readOnly?: boolean;
  /** 动作 page.open：与正文里点链接同一条路 */
  onOpenPage?: (rel: string) => void;
}) {
  const { t } = useTranslation('editor');
  const frame = useRef<HTMLIFrameElement>(null);
  const root = useWikiStore(s => s.root);
  const current = useRef({ state, onStateChange, texts, textEditing, onTextsChange, onFinishTextEditing, root, page, topic, moduleId, title, permissions, readOnly, onOpenPage });
  current.current = { state, onStateChange, texts, textEditing, onTextsChange, onFinishTextEditing, root, page, topic, moduleId, title, permissions, readOnly, onOpenPage };
  const [asks, setAsks] = useState<PendingAsk[]>([]);
  const caller = useRef<ReturnType<typeof createModuleCaller> | null>(null);
  if (!caller.current) {
    caller.current = createModuleCaller({ ask: request => new Promise<boolean>(resolve => setAsks(list => [...list, { ...request, resolve }])) });
  }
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
      } else if (message.type === 'call' && (typeof message.callId === 'number' || typeof message.callId === 'string') && typeof message.action === 'string') {
        const { callId } = message;
        const reply = (result: { ok: true; value: unknown } | { ok: false; error: string }) => {
          if (!active) return;
          element.contentWindow?.postMessage({ channel: MODULE_CHANNEL, token, type: 'callResult', callId, ...result }, '*');
        };
        const now = current.current;
        const ctx: ModuleCallContext = {
          root: now.root, page: now.page, topic: now.topic, id: now.moduleId, title: now.title,
          permissions: now.permissions, readOnly: now.readOnly, openPage: rel => current.current.onOpenPage(rel),
        };
        void caller.current!(ctx, message.action, message.params).then(
          value => reply({ ok: true, value: value ?? null }),
          (cause: unknown) => reply({ ok: false, error: cause instanceof Error ? cause.message : String(cause) }),
        );
      } else if (message.type === 'height' && typeof message.value === 'number' && Number.isFinite(message.value)) {
        setHeight(Math.max(MIN_HEIGHT, Math.min(MAX_HEIGHT, Math.ceil(message.value))));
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
      const { page: pageRel, topic: topicDir, moduleId: id } = current.current;
      runtime = createModuleRuntime(format === 'react' ? '' : html, token, initialState, compiled, current.current.texts, { page: pageRel, topic: topicDir, id });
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

  // 页面改名、换了编号：告诉模块它现在在哪（不重载 iframe）
  useEffect(() => {
    if (!ready.current) return;
    frame.current?.contentWindow?.postMessage({ channel: MODULE_CHANNEL, token: session.current, type: 'context', value: { page, topic, id: moduleId } }, '*');
  }, [page, topic, moduleId]);

  // 同主题共享数据变了（别的模块写的、助手直接改的）：声明了 data 且用户允许过的模块才收到
  const wantsData = permissions.includes('data');
  useEffect(() => {
    if (!root || !topic || !wantsData) return;
    return subscribeTopicData(root, topic, (name, value) => {
      const now = current.current;
      if (!ready.current || !hasModuleGrant(moduleGrantKey(now.page, now.moduleId, now.title), 'data')) return;
      frame.current?.contentWindow?.postMessage({ channel: MODULE_CHANNEL, token: session.current, type: 'data', name, value }, '*');
    });
  }, [root, topic, wantsData]);

  const ask = asks[0];
  // 关闭动画期间还显示刚答完的那一条，不闪成空框
  const lastAsk = useRef<PendingAsk | null>(null);
  if (ask) lastAsk.current = ask;
  const shown = ask ?? lastAsk.current;
  const answer = (allowed: boolean) => {
    if (!ask) return;
    ask.resolve(allowed);
    // 取消按钮与关闭回调可能连着来两次：只出队这一个
    setAsks(list => (list[0] === ask ? list.slice(1) : list));
  };

  return (
    <div className="relative">
      {loading && <div className="px-3 py-2 text-meta text-muted-foreground" role="status">{t('module.loading')}</div>}
      {error && <div className="flex items-start gap-2 px-3 py-2 text-meta text-destructive" role="alert">
        <span className="min-w-0 flex-1 break-words">{error}</span>
        <button type="button" className="shrink-0 underline" onClick={() => setRevision(value => value + 1)}>{t('module.reload')}</button>
      </div>}
      <iframe ref={frame} title={title} sandbox="allow-scripts" referrerPolicy="no-referrer"
        className="block w-full border-0 bg-background" style={{ height }} />
      <AlertDialog open={!!ask} onOpenChange={open => { if (!open) answer(false); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{shown ? t(`module.permission.${shown.permission}`) : ''}</AlertDialogTitle>
            <AlertDialogDescription>{shown ? t('module.permission.detail', { title: shown.title || t('module.placeholder'), action: shown.action }) : ''}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel onClick={() => answer(false)}>{t('module.permission.deny')}</AlertDialogCancel>
            <AlertDialogAction onClick={() => answer(true)}>{t('module.permission.allow')}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
