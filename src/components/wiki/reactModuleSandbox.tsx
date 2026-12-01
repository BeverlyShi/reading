/** 仅进入隔离 iframe 的独立 bundle；不导入任何应用 service、store 或 Tauri API。 */
import * as React from 'react';
import * as ReactDOM from 'react-dom';
import * as ReactDOMClient from 'react-dom/client';
import * as JSXRuntime from 'react/jsx-runtime';
import * as Icons from 'lucide-react';
import * as Button from '@/components/ui/button';
import * as Card from '@/components/ui/card';
import * as Badge from '@/components/ui/badge';
import * as Table from '@/components/ui/table';
import * as Tabs from '@/components/ui/tabs';
import * as Accordion from '@/components/ui/accordion';
import * as Toggle from '@/components/ui/toggle';
import * as ToggleGroup from '@/components/ui/toggle-group';
import * as Alert from '@/components/ui/alert';
import * as Stepper from '@/components/reui/stepper';
import * as Input from '@/components/ui/input';
import * as Dialog from '@/components/ui/dialog';
import * as AlertDialog from '@/components/ui/alert-dialog';
import * as Select from '@/components/ui/select';
import * as Popover from '@/components/ui/popover';
import * as Tooltip from '@/components/ui/tooltip';
import * as Progress from '@/components/ui/progress';
import * as ScrollArea from '@/components/ui/scroll-area';
import * as Separator from '@/components/ui/separator';
import * as Collapsible from '@/components/ui/collapsible';
import * as DropdownMenu from '@/components/ui/dropdown-menu';
import * as ContextMenu from '@/components/ui/context-menu';
import * as Sheet from '@/components/ui/sheet';
import * as Breadcrumb from '@/components/ui/breadcrumb';
import * as Attachment from '@/components/ui/attachment';
import * as Command from '@/components/ui/command';
import * as Toaster from '@/components/ui/sonner';
import * as Sonner from 'sonner';
import * as CVA from 'class-variance-authority';
import * as Clsx from 'clsx';
import * as TailwindMerge from 'tailwind-merge';
import { editableTimeline } from './editableModuleTimeline';
import { EditableText, sandboxTexts } from './ModuleEditableText';
import * as Utils from '@/lib/utils';
import * as PlanKit from './modulePlanKit';
import type { ModuleState } from '@/services/wiki/interactiveModule';
import { MODULE_ON_DEMAND } from '@reading/core/wikiModuleSpec';

declare global {
  interface Window {
    readingModule: {
      getState: () => ModuleState;
      setState: (state: ModuleState) => void;
      getText: (id: string, fallback: string) => string;
      setText: (id: string, text: string) => void;
      isTextEditing: () => boolean;
      getContext: () => ModuleContext;
      call: (action: string, params?: unknown) => Promise<unknown>;
    };
  }
}

/** 模块在哪：所在页面、所属主题（不在主题里为 null）、模块编号 */
export interface ModuleContext {
  page: string;
  topic: string | null;
  id: string | null;
}

/** 调 app 动作（如 page.open、data.read、data.write）；被拒绝或失败时 reject，错误信息可直接展示 */
export function callApp(action: string, params?: Record<string, unknown>): Promise<unknown> {
  return window.readingModule.call(action, params);
}

const subscribeContext = (notify: () => void) => {
  window.addEventListener('reading:context', notify);
  return () => window.removeEventListener('reading:context', notify);
};

export function useModuleContext(): ModuleContext {
  return React.useSyncExternalStore(subscribeContext, () => window.readingModule.getContext());
}

const reportError = (error: unknown) => window.dispatchEvent(new ErrorEvent('error', { message: error instanceof Error ? error.message : String(error) }));

/**
 * 本主题的一份共享数据（同主题的模块跨页面共用，改了实时同步）：首次读盘，订阅变化，setValue 整体写回。
 * 需要在模块的 permissions 里声明 data。读失败在模块上报错；写失败退回写之前的值并 reject。
 */
export function useTopicData<T extends Record<string, unknown>>(name: string, initial: T): [T, (next: T | ((previous: T) => T)) => Promise<void>] {
  const initialRef = React.useRef(initial);
  const [value, setValue] = React.useState<T>(initial);
  const latest = React.useRef(value);
  latest.current = value;
  React.useEffect(() => {
    let alive = true;
    const apply = (next: unknown) => {
      if (!alive) return;
      const resolved = next && typeof next === 'object' && !Array.isArray(next) ? next as T : initialRef.current;
      latest.current = resolved;
      setValue(resolved);
    };
    const onData = (event: Event) => {
      const detail = (event as CustomEvent<{ name: string; value: unknown }>).detail;
      if (detail?.name === name) apply(detail.value);
    };
    window.addEventListener('reading:data', onData);
    callApp('data.read', { name }).then(apply, reportError);
    return () => {
      alive = false;
      window.removeEventListener('reading:data', onData);
    };
  }, [name]);
  const update = React.useCallback(async (next: T | ((previous: T) => T)) => {
    const previous = latest.current;
    const resolved = typeof next === 'function' ? (next as (previous: T) => T)(previous) : next;
    latest.current = resolved;
    setValue(resolved);
    try {
      await callApp('data.write', { name, value: resolved });
    } catch (error) {
      if (latest.current === resolved) {
        latest.current = previous;
        setValue(previous);
      }
      throw error;
    }
  }, [name]);
  return [value, update];
}

/** 一个模块使用一个持久化状态对象；普通 React useState 仍可用于临时 UI 状态。 */
export function useModuleState<T extends ModuleState>(defaults: T): [T, React.Dispatch<React.SetStateAction<T>>] {
  const initial = React.useRef(defaults);
  const [state, setState] = React.useState(() => ({ ...initial.current, ...window.readingModule.getState() }) as T);
  React.useEffect(() => {
    const sync = () => setState({ ...initial.current, ...window.readingModule.getState() } as T);
    window.addEventListener('reading:state', sync);
    sync();
    return () => window.removeEventListener('reading:state', sync);
  }, []);
  const update = React.useCallback<React.Dispatch<React.SetStateAction<T>>>(next => {
    const previous = { ...initial.current, ...window.readingModule.getState() } as T;
    window.readingModule.setState(typeof next === 'function' ? next(previous) : next);
  }, []);
  return [state, update];
}

const modules: Record<string, unknown> = {
  react: React,
  'react-dom': ReactDOM,
  'react-dom/client': ReactDOMClient,
  'react/jsx-runtime': JSXRuntime,
  'lucide-react': Icons,
  sonner: Sonner,
  'class-variance-authority': CVA,
  clsx: Clsx,
  'tailwind-merge': TailwindMerge,
  '@/lib/utils': Utils,
  '@/lib/module-state': { useModuleState },
  '@/lib/reading-app': { callApp, useModuleContext, useTopicData },
  '@/components/plan': PlanKit,
  '@/components/ui/button': Button,
  '@/components/ui/card': Card,
  '@/components/ui/badge': Badge,
  '@/components/ui/table': Table,
  '@/components/ui/tabs': Tabs,
  '@/components/ui/accordion': Accordion,
  '@/components/ui/toggle': Toggle,
  '@/components/ui/toggle-group': ToggleGroup,
  '@/components/ui/alert': Alert,
  '@/components/reui/stepper': Stepper,
  '@/components/ui/input': Input,
  '@/components/ui/dialog': Dialog,
  '@/components/ui/alert-dialog': AlertDialog,
  '@/components/ui/select': Select,
  '@/components/ui/popover': Popover,
  '@/components/ui/tooltip': Tooltip,
  '@/components/ui/progress': Progress,
  '@/components/ui/scroll-area': ScrollArea,
  '@/components/ui/separator': Separator,
  '@/components/ui/collapsible': Collapsible,
  '@/components/ui/dropdown-menu': DropdownMenu,
  '@/components/ui/context-menu': ContextMenu,
  '@/components/ui/sheet': Sheet,
  '@/components/ui/breadcrumb': Breadcrumb,
  '@/components/ui/attachment': Attachment,
  '@/components/ui/command': Command,
  '@/components/ui/sonner': Toaster,
  '@/components/reui/timeline': editableTimeline,
  '@/components/ui/editable-text': { EditableText },
};

/** 常驻模块表里的 import 路径：加上 core 的 MODULE_ON_DEMAND 名单必须与 MODULE_ALLOWED_IMPORTS 一致（测试钉死） */
export const SANDBOX_MODULE_NAMES: readonly string[] = Object.keys(modules);

const onDemandNames = new Set(Object.values(MODULE_ON_DEMAND).flat());
const registered: Record<string, unknown> = {};

/** 按需运行时（/module-runtime/<名>.js）加载后把自己的导出登记进来；只收 MODULE_ON_DEMAND 里的名字 */
export function registerModule(name: string, exports: unknown): void {
  if (!onDemandNames.has(name)) throw new Error(sandboxTexts().missingModule(name));
  registered[name] = exports;
}

export function requireModule(name: string): unknown {
  if (Object.prototype.hasOwnProperty.call(modules, name)) return modules[name];
  if (Object.prototype.hasOwnProperty.call(registered, name)) return registered[name];
  throw new Error(sandboxTexts().missingModule(name));
}

export function renderModule(exports: Record<string, unknown>) {
  const named = Object.keys(exports).filter(name => /^[A-Z]/.test(name) && typeof exports[name] === 'function');
  const Component = exports.default ?? exports.Pattern ?? (named.length === 1 ? exports[named[0]] : undefined);
  if (!Component) throw new Error(sandboxTexts().noExport);
  const report = (error: unknown) => window.dispatchEvent(new ErrorEvent('error', { message: error instanceof Error ? error.message : String(error) }));
  const root = ReactDOMClient.createRoot(document.getElementById('reading-module-root')!, { onUncaughtError: report });
  root.render(React.isValidElement(Component) ? Component : React.createElement(Component as React.ComponentType));
}
