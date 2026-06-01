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

import React from "react";
import ReactDOM from "react-dom/client";
import { TooltipProvider } from "@/components/ui/tooltip";
import App from "./App";

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <TooltipProvider>
      <App />
    </TooltipProvider>
  </React.StrictMode>
);

import './verify';
