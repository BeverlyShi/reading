---
name: epubjs-highlight-lifecycle
description: epubjs annotation highlight 高亮的生命周期规则：跨页跳转时注解注入时机问题，以及 display() 返回 void 而非 Promise 的类型陷阱
metadata:
  type: project
---

## epubjs 高亮注解的生命周期规则（2026-05-25 诊断确认）

### 核心规则

`rendition.annotations.highlight(cfiRange)` 做两件事：
1. 将注解登记到全局注解注册表 `annotations._annotations`
2. 若目标 CFI 当前已在 iframe 渲染范围内，立即注入 SVG 高亮到 DOM

`rendition.display(cfi)` 跨页或跨章节时会销毁当前 iframe 并重建。新 iframe 完成渲染后触发 `rendered` 事件，epubjs 在此时尝试重新注入所有属于该视口的注解。

**问题**：若注解在 `display()` 之前注册，新 iframe 渲染时的注解重注入步骤（`_add` 方法）依赖 `view.document` 已就绪，若时机不对会静默失败，导致高亮不显示。

### 正确的高亮注册时序

**错误做法（Bug 2 的根因）**：
```
addHighlight(cfiRange) → display(targetCfi) → waitForRendered → getHighlightRect
```

**正确做法**：
```
display(targetCfi) → waitForRendered → addHighlight(cfiRange) → getHighlightRect
```

即：先跳转，等待 `rendered` 事件确认 iframe 稳定后，再注册高亮。

### 同页 vs 跨页判断

用 `getHighlightRect(cfiRange)` 返回值是否为 null 来判断：
- 非 null：说明目标 CFI 的 DOM 已在当前 iframe 中，可立即注册高亮
- null：说明跨页/跨章节，需等待 `rendered` 事件后再注册

### display() 返回类型陷阱

`useEpub.ts` 中 `display` 函数的 TypeScript 签名是 `void`，但实际的 `renditionRef.current?.display(t)` 返回 Promise。
`await display(...)` 等待的是 `void`，立即 resolve，不会等待 epubjs 真正完成渲染。

**修复**：改为 `display: (target: string) => Promise<void>`，实现改为 `return renditionRef.current?.display(t) ?? Promise.resolve()`。

### 参见
- [[project-mindmap-v2-rewrite]] — 同批次 bug review

