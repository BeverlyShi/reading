// test-setup.ts 的 DOM 一半：只在 jsdom 环境里加载（node 环境的测试文件没有 document）。
import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach, vi } from 'vitest';

afterEach(() => {
  cleanup();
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
