/**
 * tools/moduleGuide.ts — 自定义模块的写作规范，browse_topics(action="module_guide") 原样返回。
 *
 * 工具说明里只留一句「先读规范」，细节都在这里按需取：写法、能 import 什么、EditableText 与
 * useModuleState、样式与隔离的边界、两个能直接跑的范例。允许 import 的清单由 MODULE_ALLOWED_IMPORTS
 * 生成，不手抄第二份；范例由测试钉死能过 checkModuleSource。
 */

import { MODULE_ALLOWED_IMPORTS } from '../wikiModuleSpec.js';
import { pick } from './lang.js';
import type { McpUiLanguage } from './types.js';

/** 常用路径的一句话说明；没列到的只出路径 */
const IMPORT_NOTES: Record<string, { zh: string; en: string }> = {
  react: { zh: 'useState / useEffect / useMemo 等', en: 'useState / useEffect / useMemo etc.' },
  'lucide-react': { zh: '图标，如 Check、Circle、ChevronRight', en: 'icons, e.g. Check, Circle, ChevronRight' },
  '@/lib/utils': { zh: 'cn() 合并类名', en: 'cn() to merge class names' },
  '@/lib/module-state': { zh: 'useModuleState，见下', en: 'useModuleState, see below' },
  '@/components/ui/editable-text': { zh: 'EditableText，见下', en: 'EditableText, see below' },
  '@/components/reui/timeline': {
    zh: 'Timeline、TimelineItem、TimelineHeader、TimelineDate、TimelineTitle、TimelineIndicator、TimelineSeparator、TimelineContent',
    en: 'Timeline, TimelineItem, TimelineHeader, TimelineDate, TimelineTitle, TimelineIndicator, TimelineSeparator, TimelineContent',
  },
  '@/components/ui/button': { zh: 'Button（variant: default / outline / secondary / ghost / destructive / link；size: sm / default / lg / icon）', en: 'Button (variant: default / outline / secondary / ghost / destructive / link; size: sm / default / lg / icon)' },
  '@/components/ui/card': { zh: 'Card、CardHeader、CardTitle、CardDescription、CardContent、CardFooter', en: 'Card, CardHeader, CardTitle, CardDescription, CardContent, CardFooter' },
  '@/components/ui/badge': { zh: 'Badge', en: 'Badge' },
  '@/components/ui/progress': { zh: 'Progress（value 0–100）', en: 'Progress (value 0–100)' },
  '@/components/ui/collapsible': { zh: 'Collapsible、CollapsibleTrigger、CollapsibleContent', en: 'Collapsible, CollapsibleTrigger, CollapsibleContent' },
  '@/components/ui/tooltip': { zh: 'Tooltip、TooltipTrigger、TooltipContent、TooltipProvider', en: 'Tooltip, TooltipTrigger, TooltipContent, TooltipProvider' },
};

/** 范例一：时间线，文字用 EditableText 包好，用户能在页面上直接改 */
export const GUIDE_TIMELINE_EXAMPLE = `import {
  Timeline, TimelineContent, TimelineDate, TimelineHeader,
  TimelineIndicator, TimelineItem, TimelineSeparator, TimelineTitle,
} from "@/components/reui/timeline"
import { EditableText } from "@/components/ui/editable-text"

const STEPS = [
  { id: "init", date: "2024-03", title: "Project initialized", text: "Repository and first architecture set up." },
  { id: "beta", date: "2024-04", title: "Beta release", text: "Shipped to early testers for feedback." },
  { id: "launch", date: "2024-06", title: "Official launch", text: "Live for all users." },
]

export function Pattern() {
  return (
    <Timeline id="project-timeline" defaultValue={2} className="w-full max-w-md py-2">
      {STEPS.map((step, index) => (
        <TimelineItem key={step.id} step={index + 1}>
          <TimelineHeader>
            <TimelineDate><EditableText id={\`\${step.id}-date\`}>{step.date}</EditableText></TimelineDate>
            <TimelineTitle><EditableText id={\`\${step.id}-title\`}>{step.title}</EditableText></TimelineTitle>
          </TimelineHeader>
          <TimelineIndicator />
          <TimelineSeparator />
          <TimelineContent><EditableText id={\`\${step.id}-text\`}>{step.text}</EditableText></TimelineContent>
        </TimelineItem>
      ))}
    </Timeline>
  )
}`;

/** 范例二：清单勾选，勾选状态用 useModuleState 存下来，重开主题还在 */
export const GUIDE_CHECKLIST_EXAMPLE = `import { CheckCircle2, Circle } from "lucide-react"
import { useModuleState } from "@/lib/module-state"

const ITEMS = [
  { id: "read", text: "Read the source" },
  { id: "notes", text: "Write three key points" },
  { id: "explain", text: "Explain it to someone" },
]

export default function Checklist() {
  const [state, setState] = useModuleState({ done: [] as string[] })
  const toggle = (id: string) => setState(prev => ({
    ...prev,
    done: prev.done.includes(id) ? prev.done.filter(x => x !== id) : [...prev.done, id],
  }))
  return (
    <div className="space-y-1 py-2">
      {ITEMS.map(item => {
        const done = state.done.includes(item.id)
        return (
          <button key={item.id} type="button" onClick={() => toggle(item.id)}
            className="flex w-full items-center gap-2 rounded-md px-2 py-1 text-left text-sm hover:bg-muted">
            {done ? <CheckCircle2 className="size-4 text-primary" /> : <Circle className="size-4 text-muted-foreground" />}
            <span className={done ? "text-muted-foreground line-through" : ""}>{item.text}</span>
          </button>
        )
      })}
    </div>
  )
}`;

function importList(lang: McpUiLanguage): string {
  const noted = MODULE_ALLOWED_IMPORTS.filter(path => IMPORT_NOTES[path]);
  const rest = MODULE_ALLOWED_IMPORTS.filter(path => !IMPORT_NOTES[path]);
  return [
    ...noted.map(path => `  - ${path} — ${pick(lang, IMPORT_NOTES[path])}`),
    `  - ${pick(lang, { zh: '其余', en: 'Also' })}: ${rest.join(', ')}`,
  ].join('\n');
}

const fence = (code: string) => `\`\`\`tsx\n${code}\n\`\`\``;

/** 写作规范全文（随界面语言） */
export function moduleGuide(lang: McpUiLanguage): string {
  if (lang === 'en') {
    return `# Writing custom modules

A module is an interactive component inside a page, written as a code block in the page markdown:

\`\`\`\`
\`\`\`reading-module {"version":1,"title":"Timeline","format":"react","layout":"block","width":100}
…source code…
\`\`\`
\`\`\`\`

- The info string is one line of JSON: version = 1; title (≤120 chars); format "react" (JSX/TSX, recommended) or "html"; layout "block" (own line), "left" / "right" (floats beside text); width = percentage 25–100. Leave out state and texts (the app fills them as the user interacts).
- The block body is the source as-is. If the source contains a run of backticks, make the fence longer than that run.
- Every write is compile-checked first (syntax, imports, export); problems come back with line and column and nothing is written.

## React rules
- Export the component to show with \`export default\` or \`export function Pattern()\`. Helpers go in the same code; there is only one file.
- TypeScript types are stripped, not checked.
- Allowed imports (nothing else; no npm installs):
${importList('en')}
- No remote URLs, no CSS imports, no relative imports (./x), no dynamic import(), no host services / stores / Tauri.
- The UI components are this app's shadcn / Base UI versions; Radix-specific examples from the web may not work. If a component is missing, write it yourself.

## Editable text and saved state
- \`EditableText\` (\`@/components/ui/editable-text\`): \`<EditableText id="intro-title">Default text</EditableText>\`. **By default wrap all reader-facing text in it** — titles, body text, dates, labels and expandable details; for data arrays wrap at render time (\`<EditableText id={\`\${item.id}-title\`}>{item.title}</EditableText>\`). Only UI-control text such as buttons and legends may stay unwrapped. Unwrapped text can't be edited on the page, and the write receipt will flag it. id must be stable and unique within the module (use data ids like \`\${item.id}-title\`, never array index or random values); children is the default plain text.
- \`useModuleState\` (\`@/lib/module-state\`): \`const [state, setState] = useModuleState({ done: [] })\`. One state object per module, JSON only, ≤64KB. Use it only for interaction state that should survive reopening; plain useState is fine for temporary UI.

## Styling and sandbox
- Tailwind: write complete class names (\`bg-emerald-500\`); never build them by concatenation (\`bg-\${color}-500\` will not be generated) — map values to full class names. The app's light theme tokens are available (\`bg-muted\`, \`text-muted-foreground\`, \`text-primary\`, \`border\`).
- Styles only apply inside the module's iframe. The module has no frame and no top/bottom padding: it sits right against the surrounding text, so add your own spacing (e.g. \`py-2\`). Height follows content (80–1200px); avoid \`100vh\`.
- The iframe has no network: fetch/XHR/WebSocket are blocked, images and fonts must be data: or blob: URLs. Put the data in the code.
- HTML format: a self-contained document or fragment with <style> and plain inline <script>; no external scripts, no type="module", no inline on* handlers or javascript: links (use addEventListener). State: window.readingModule.getState() / setState(obj), listen to the "reading:state" event.

## Example 1: timeline with editable text
${fence(GUIDE_TIMELINE_EXAMPLE)}

## Example 2: checklist with saved state
${fence(GUIDE_CHECKLIST_EXAMPLE)}

## Reading and changing modules
- browse_topics(action="read_page", page) shows each module as a placeholder line \`[reading-module m1: …]\`; browse_topics(action="read_page", page, module="m1") returns its full code, state and texts.
- To change one module use edit_page(action="edit_module", page, module="m1", code / module_format / title / layout / width). state and texts are kept; if you changed EditableText ids or the state shape, pass reset_texts / reset_state.`;
  }
  return `# 自定义模块写作规范

模块是页面里的可交互组件，在页面 markdown 里写成一个代码块：

\`\`\`\`
\`\`\`reading-module {"version":1,"title":"时间线","format":"react","layout":"block","width":100}
…源码…
\`\`\`
\`\`\`\`

- 信息串是单行 JSON：version 固定 1；title（≤120 字）；format 是 "react"（JSX/TSX，推荐）或 "html"；layout 是 "block"（独占一行）、"left" / "right"（靠左 / 靠右，文字环绕）；width 是宽度百分比 25–100。state 和 texts 不用写（用户交互时由 app 填）。
- 块体是源码原样。源码里有连续反引号时，围栏要比它更长。
- 每次写入前都会编译检查（语法、import、导出），有问题会带行列报回来，不会写入。

## React 规则
- 用 \`export default\` 或 \`export function Pattern()\` 导出要显示的组件；辅助组件、函数写在同一段代码里，只有这一个文件。
- TypeScript 只去掉类型，不做类型检查。
- 允许 import 的只有这些（不能装 npm 包）：
${importList('zh')}
- 不要远程 URL、CSS import、相对路径 import（./x）、动态 import()，不要访问宿主的 service / store / Tauri。
- UI 组件是本 app 的 shadcn / Base UI 版本，网上基于 Radix 的写法不保证能用；缺的组件自己在代码里实现。

## 可编辑文字与持久状态
- \`EditableText\`（\`@/components/ui/editable-text\`）：\`<EditableText id="intro-title">默认文字</EditableText>\`。**模块里给读者看的文字默认全部用它包**——标题、正文、日期、标签、点开后的说明都算，数据数组里的文字在渲染处包（\`<EditableText id={\`\${item.id}-title\`}>{item.title}</EditableText>\`）；只有按钮、图例这类界面控件的文字可以不包。不包的文字用户在页面上改不了，写入回执会提醒。id 在模块内必须稳定唯一（列表用数据 id，如 \`\${item.id}-title\`，不要用下标或随机值）；children 是默认纯文本。
- \`useModuleState\`（\`@/lib/module-state\`）：\`const [state, setState] = useModuleState({ done: [] })\`。一个模块一个状态对象，只能放 JSON，≤64KB。只有需要重开后保留的交互状态才用它；临时 UI 状态用普通 useState。

## 样式与沙箱
- Tailwind 类名必须写完整（\`bg-emerald-500\`），不能拼接（\`bg-\${color}-500\` 不会生成），按值映射到完整类名。可用 app 的浅色主题 token（\`bg-muted\`、\`text-muted-foreground\`、\`text-primary\`、\`border\`）。
- 样式只作用于模块自己的 iframe。模块没有外框、上下没有内边距，紧贴上下文正文，需要的留白自己加（如 \`py-2\`）。高度随内容（80–1200px），不要依赖 \`100vh\`。
- iframe 不能联网：fetch / XHR / WebSocket 都被拦，图片和字体只能用 data: 或 blob: URL。数据直接写在代码里。
- HTML 格式：自包含的文档或片段，可带 <style> 和内联的普通 <script>；不支持外部脚本、type="module"、内联 on* 事件属性和 javascript: 链接（用 addEventListener）。状态用 window.readingModule.getState() / setState(对象)，监听 "reading:state" 事件。

## 范例一：可直接改文字的时间线
${fence(GUIDE_TIMELINE_EXAMPLE)}

## 范例二：勾选状态会保存的清单
${fence(GUIDE_CHECKLIST_EXAMPLE)}

## 读和改已有模块
- browse_topics(action="read_page", page) 里每个模块是一行占位 \`[reading-module m1: …]\`；browse_topics(action="read_page", page, module="m1") 返回它的完整源码、state、texts。
- 只改一个模块用 edit_page(action="edit_module", page, module="m1", code / module_format / title / layout / width)。state 和 texts 默认保留；改了 EditableText 的 id 或状态结构，传 reset_texts / reset_state。`;
}
