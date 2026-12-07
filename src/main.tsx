// Polyfill: WKWebView implements ReadableStream but not Symbol.asyncIterator.
// pdfjs-dist v6 uses `for await (const value of readableStream)` in getTextContent(),
// which requires this iterator protocol.
if (typeof ReadableStream !== 'undefined' && !(Symbol.asyncIterator in ReadableStream.prototype)) {
  Object.defineProperty(ReadableStream.prototype, Symbol.asyncIterator, {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    value: async function* (this: ReadableStream<any>) {
      const reader = this.getReader();
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) return;
          yield value;
        }
      } finally {
        reader.releaseLock();
      }
    },
    configurable: true,
    writable: true,
  });
}

// 界面语言尽早同步初始化：首帧就是最终语言，不闪
import "@/i18n";
import React from "react";
import ReactDOM from "react-dom/client";
import { TooltipProvider } from "@/components/ui/tooltip";
import App from "./App";
import { installGlobalErrorHandlers } from "@/services/errorLogSink";
import { installLongTaskProbe } from "@/services/longTaskProbe";
import AppErrorBoundary from "@/components/AppErrorBoundary";

// 全局错误处理器与长任务探针：记进本地诊断日志（正式版也记，设置里可导出）
installGlobalErrorHandlers();
installLongTaskProbe();

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <AppErrorBoundary>
      <TooltipProvider>
        <App />
      </TooltipProvider>
    </AppErrorBoundary>
  </React.StrictMode>
);

import './verify';
if (import.meta.env.DEV) {
  import('./devtools/rechunk');
}
