import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import i18n from '@/i18n';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { isModuleState, isModuleTexts, type ModulePermission, type ModuleState, type ModuleTexts, type ModuleFormat } from '@/services/wiki/interactiveModule';
import { createModuleCaller, type ModuleCallContext, type ModulePermissionAnswer, type ModulePermissionRequest } from '@/services/wiki/moduleActions';
import { hasModuleGrant, hasTopicGrant, moduleGrantKey } from '@/services/wiki/modulePermissions';
import { isPlanOnlyModule } from '@reading/core/wikiModuleSpec';
import { Checkbox } from '@/components/ui/checkbox';
import { Check, Sparkles, X } from '@/components/ui/icons';
import { cn } from '@/lib/utils';
import {
  getTopicDataChanges, keepTopicDataChange, revertTopicDataChange, subscribeTopicData, subscribeTopicDataChanges, type TopicDataChange,
} from '@/services/wiki/topicData';
import { useWikiStore } from '@/stores/wikiStore';
import { createModuleRuntime, MODULE_CHANNEL } from './interactiveModuleRuntime';

const EMPTY_TEXTS: ModuleTexts = {};
const NO_PERMISSIONS: readonly ModulePermission[] = [];
const NOOP = () => {};
/** iframe 高度的上下限：上限只防失控（学习路线这类长模块要放得下） */
const MIN_HEIGHT = 80;
const MAX_HEIGHT = 8000;

/**
 * 改动批注卡归谁显示：同一页里几个模块用同一份数据时，只在最先用到它的那个模块上方出一张。
 * 键 = 根 + 页面 + 数据名，值 = 那个模块的占位符号。
 */
const changeCardOwners = new Map<string, symbol>();

const ICON_BTN = 'inline-flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors outline-hidden focus-visible:ring-2 focus-visible:ring-[var(--review-line)] disabled:opacity-40';

/** 助手直接改了这份共享数据：一句说明 + 整张保留 / 撤销 */
function TopicDataChangeCard({ change }: { change: TopicDataChange }) {
  const { t } = useTranslation('editor');
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState('');
  const revert = () => {
    setBusy(true);
    setFailed('');
    revertTopicDataChange(change).catch((cause: unknown) => {
      setFailed(cause instanceof Error ? cause.message : String(cause));
      setBusy(false);
    });
  };
  return (
    <div role="status" className="mb-1.5 rounded-lg border border-[var(--review-line)] bg-review-soft px-3 py-1.5">
      <div className="-mr-1.5 flex items-center gap-2">
        <Sparkles aria-hidden="true" className="size-3 shrink-0 text-review" />
        <span className="min-w-0 flex-1 truncate text-meta text-fg-2">
          {t('module.dataChange.title', { name: change.name })}
          {change.keys.length > 0 && <span className="text-muted-foreground"> · {t('module.dataChange.keys', { keys: change.keys.slice(0, 4).join(t('module.dataChange.sep')) })}</span>}
        </span>
        <button type="button" disabled={busy} onClick={() => keepTopicDataChange(change)}
          aria-label={t('module.dataChange.keep')} title={t('module.dataChange.keep')}
          className={cn(ICON_BTN, 'text-fg-2 hover:bg-background hover:text-foreground')}>
          <Check className="size-3.5" />
        </button>
        <button type="button" disabled={busy} onClick={revert}
          aria-label={t('module.dataChange.revert')} title={t('module.dataChange.revert')}
          className={cn(ICON_BTN, 'hover:bg-background hover:text-foreground')}>
          <X className="size-3.5" />
        </button>
      </div>
      {failed && <p role="alert" className="text-meta text-destructive">{failed}</p>}
    </div>
  );
}

interface PendingAsk extends ModulePermissionRequest {
  resolve: (answer: ModulePermissionAnswer) => void;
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
  onOpenPage?: (rel: string, opts?: { beside?: boolean }) => void;
}) {
  const { t } = useTranslation('editor');
  const frame = useRef<HTMLIFrameElement>(null);
  const root = useWikiStore(s => s.root);
  const current = useRef({ state, onStateChange, texts, textEditing, onTextsChange, onFinishTextEditing, root, page, topic, moduleId, title, permissions, readOnly, onOpenPage, format, code });
  current.current = { state, onStateChange, texts, textEditing, onTextsChange, onFinishTextEditing, root, page, topic, moduleId, title, permissions, readOnly, onOpenPage, format, code };
  const [asks, setAsks] = useState<PendingAsk[]>([]);
  const caller = useRef<ReturnType<typeof createModuleCaller> | null>(null);
  if (!caller.current) {
    caller.current = createModuleCaller({ ask: request => new Promise<ModulePermissionAnswer>(resolve => setAsks(list => [...list, { ...request, resolve }])) });
  }
  const session = useRef('');
  const ready = useRef(false);
  const textEchoes = useRef<ModuleTexts[]>([]);
  const canEditTexts = !!onTextsChange;
  const [height, setHeight] = useState(180);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [revision, setRevision] = useState(0);
  // 这个模块读写过的共享数据名：外部改了其中一份，在它上方出批注卡
  const [usedData, setUsedData] = useState<readonly string[]>([]);
  const owner = useRef(Symbol('module'));
  const dataChanges = useSyncExternalStore(subscribeTopicDataChanges, getTopicDataChanges);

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
          permissions: now.permissions, format: now.format, code: now.code, readOnly: now.readOnly, openPage: (rel, opts) => current.current.onOpenPage(rel, opts),
        };
        const action = message.action;
        const params = message.params as { name?: unknown } | null;
        void caller.current!(ctx, action, message.params).then(
          value => {
            if ((action === 'data.read' || action === 'data.write') && typeof params?.name === 'string') {
              const name = params.name;
              const claim = `${now.root}\n${now.page}\n${name}`;
              if (!changeCardOwners.has(claim)) changeCardOwners.set(claim, owner.current);
              setUsedData(list => (list.includes(name) ? list : [...list, name]));
            }
            reply({ ok: true, value: value ?? null });
          },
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
      const allowed = isPlanOnlyModule(now.format, now.code) || hasModuleGrant(moduleGrantKey(now.page, now.moduleId, now.title), 'data')
        || (!!now.topic && hasTopicGrant(now.topic, 'data'));
      if (!ready.current || !allowed) return;
      frame.current?.contentWindow?.postMessage({ channel: MODULE_CHANNEL, token: session.current, type: 'data', name, value }, '*');
    });
  }, [root, topic, wantsData]);

  // 卸载时让出批注卡
  useEffect(() => () => {
    for (const [key, value] of changeCardOwners) if (value === owner.current) changeCardOwners.delete(key);
  }, []);
  const cards = dataChanges.filter(change => change.root === root && change.topic === topic && usedData.includes(change.name)
    && changeCardOwners.get(`${root}\n${page}\n${change.name}`) === owner.current);

  const ask = asks[0];
  // 关闭动画期间还显示刚答完的那一条，不闪成空框
  const lastAsk = useRef<PendingAsk | null>(null);
  if (ask) lastAsk.current = ask;
  const shown = ask ?? lastAsk.current;
  // 「这个主题里的其他模块也允许」：记的是勾给哪一次询问的，换下一条询问自然回到不勾
  const [topicCheckedFor, setTopicCheckedFor] = useState<PendingAsk | null>(null);
  const allowTopic = !!shown && topicCheckedFor === shown;
  const answer = (allowed: boolean) => {
    if (!ask) return;
    ask.resolve({ allowed, allowTopic: allowed && allowTopic && !!ask.topic });
    // 取消按钮与关闭回调可能连着来两次：只出队这一个
    setAsks(list => (list[0] === ask ? list.slice(1) : list));
  };

  return (
    <div className="relative">
      {cards.map(change => <TopicDataChangeCard key={change.name} change={change} />)}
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
          <AlertDialogFooter className="sm:items-center">
            {shown?.topic && (
              <label className="flex min-w-0 items-center gap-2 text-xs text-fg-2 sm:mr-auto">
                <Checkbox checked={allowTopic} onCheckedChange={checked => setTopicCheckedFor(checked ? shown : null)} />
                {t('module.permission.allowTopic')}
              </label>
            )}
            <AlertDialogCancel onClick={() => answer(false)}>{t('module.permission.deny')}</AlertDialogCancel>
            <AlertDialogAction onClick={() => answer(true)}>{t('module.permission.allow')}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
