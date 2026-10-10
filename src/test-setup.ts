import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach, vi } from 'vitest';
import i18n from '@/i18n';

// ── 界面语言固定中文 ────────────────────────────────────────────────────────────
// jsdom 的 navigator.language 是 en-US，开发 / 测试环境又放开了跟随系统（i18nAvailable），不强制的话
// 现有大量中文断言全挂。要测英文的用例自己 changeLanguage('en')，收尾这里再切回来。
void i18n.changeLanguage('zh');

// ── 用例收尾：不让定时器活过用例 ──────────────────────────────────────────────
// @tiptap/extension-bubble-menu（3.30.5，最新 3.31.3 同样）的 BubbleMenuView.destroy() 只解绑
// 事件，不清 handleDebouncedUpdate 设下的 250ms 防抖定时器。渲染过 WikiEditor 的用例卸载后，
// 这只定时器照样触发，进 shouldShow 去摸 document。本机快：下一份文件的 jsdom 早已就位，
// 没事；CI 慢：撞在环境回收之后，就是 `ReferenceError: document is not defined` 的 Unhandled
// Error（用例全绿也算红）。
// 治法：记下用例期间登记的每只 setTimeout，用例收尾时把还没触发的一律清掉——这正是
// destroy() 本该做的事。不用假定时器：这些用例大量依赖 waitFor，vitest 的假定时器会让它挂死。
// vitest 的 jsdom 环境不接管 setTimeout（window === globalThis，用的是 Node 原生定时器），
// 所以包一层 globalThis.setTimeout 就够了；vitest 自己的超时计时走 getSafeTimers 备份，不受影响。
type Timer = ReturnType<typeof globalThis.setTimeout>;
const realSetTimeout = globalThis.setTimeout;
const realClearTimeout = globalThis.clearTimeout;
const pendingTimers = new Set<Timer>();

globalThis.setTimeout = Object.assign(
  (handler: (...args: unknown[]) => void, delay?: number, ...args: unknown[]): Timer => {
    const id: Timer = realSetTimeout(() => {
      pendingTimers.delete(id);
      handler(...args);
    }, delay);
    pendingTimers.add(id);
    return id;
  },
  { __promisify__: realSetTimeout.__promisify__ },
) as typeof globalThis.setTimeout;

afterEach(async () => {
  cleanup();
  if (i18n.language !== 'zh') await i18n.changeLanguage('zh');
  if (pendingTimers.size === 0) return;
  // @tiptap/react 的 useEditor 为兼容 StrictMode，把 editor.destroy() 放在 1ms 的定时器里；
  // 先让它跑完（编辑器真的销毁了），再清剩下的残留。同时长的 Node 定时器按登记顺序触发，
  // 这里的 1ms 一定排在它后面。
  await new Promise(resolve => realSetTimeout(resolve, 1));
  for (const id of pendingTimers) realClearTimeout(id);
  pendingTimers.clear();
});

// jsdom doesn't implement scrollIntoView
Element.prototype.scrollIntoView = vi.fn();

// Command and ScrollArea use browser layout/animation APIs absent from jsdom.
globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};
Element.prototype.getAnimations = () => [];

// jsdom doesn't implement matchMedia; shadcn Sidebar 拿它判窄屏（useIsMobile）。
// 桌面壳里永远是宽屏，桩成不匹配即可。
window.matchMedia ??= ((query: string) => ({
  matches: false,
  media: query,
  onchange: null,
  addListener() {},
  removeListener() {},
  addEventListener() {},
  removeEventListener() {},
  dispatchEvent: () => false,
})) as typeof window.matchMedia;
