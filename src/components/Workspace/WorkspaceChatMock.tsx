/**
 * WorkspaceChatMock — 左栏 AI 对话（B-1 mock，视觉对齐真实 ChatPanel）
 * B-2 替换为真实 ChatPanel（接真实 book + AI）。
 */

import { Send } from 'lucide-react';
import {
  useWorkspaceLayout,
  useCurrentMockBook,
  useWorkspaceMockStore,
} from '@/stores/workspaceMockStore';

export function WorkspaceChatMock() {
  const { mode, view } = useWorkspaceLayout();
  const book = useCurrentMockBook();
  const projectName = useWorkspaceMockStore(s => {
    const p = s.projects.find(x => x.id === s.currentProjectId);
    return p?.name ?? '';
  });

  const reading = view === 'read';
  const short = book?.title ?? '';

  // 范围提示（只在读书页出现，跟随按钮名对齐）
  const scopeHint = reading
    ? mode === 'book'
      ? `我现在只看《${short}》 —— 想深挖跨书，点右上「加入项目」`
      : `我现在只看《${short}》 —— 想跨书一起想，点右上「看全景」`
    : null;

  // mock 消息
  const messages = mode === 'blank'
    ? [{ who: 'ai', text: `想研究「${projectName}」的什么？先跟我聊，我陪你发散；需要时再点右上「导入内容」给研究接地。画布现在还空着——我们聊出的要点，会先变成未接地的想法节点。` }]
    : reading
      ? [
          { who: 'me', text: '这一章在讲什么？' },
          { who: 'ai', text: `作者用一段崩溃的开场，引出"忙碌大脑"的根源：电子屏幕让大脑主时钟误判昼夜，连锁影响睡眠与注意力。右侧是${mode === 'book' ? '这本书的脑图' : '它在项目里的节点'}。` },
        ]
      : [{ who: 'ai', text: `这是「${projectName}」项目，已纳入多个来源。我现在综合整个项目来回答你。点画布上的领地或「想专注阅读 ↩」，就能打开任一本书来读。` }];

  return (
    <div className="h-full flex flex-col bg-card">
      {/* header */}
      <div className="h-[42px] shrink-0 border-b border-border flex items-center gap-2 px-3.5">
        <span className="w-[22px] h-[22px] rounded-md bg-gradient-to-br from-indigo-900 to-indigo-950 text-amber-300 text-[10px] font-black flex items-center justify-center">AI</span>
        <span className="text-[13px] font-bold">AI 对话</span>
      </div>

      {/* scope note */}
      {scopeHint && (
        <div className="shrink-0 px-3.5 py-2 border-b border-border bg-violet-50/40 text-[11px] leading-snug text-muted-foreground">
          {scopeHint}
        </div>
      )}

      {/* messages */}
      <div className="flex-1 overflow-auto p-3.5 flex flex-col gap-3">
        {messages.map((m, i) => (
          <div key={i} className={m.who === 'me' ? 'self-end max-w-[85%]' : 'max-w-[92%]'}>
            <div className="text-[10px] font-semibold text-muted-foreground mb-1">{m.who === 'me' ? '我' : 'AI 助手'}</div>
            <div className={
              m.who === 'me'
                ? 'text-[12.5px] leading-relaxed rounded-xl px-2.5 py-2 bg-indigo-950 text-indigo-100'
                : 'text-[12.5px] leading-relaxed rounded-xl px-2.5 py-2 bg-muted text-foreground'
            }>
              {m.text}
            </div>
          </div>
        ))}
      </div>

      {/* input（mock，禁用态） */}
      <div className="shrink-0 border-t border-border p-3 flex gap-2 items-center">
        <input
          disabled
          placeholder={mode === 'blank' ? `和我聊聊你想研究「${projectName}」的什么…` : reading ? `问《${short}》…` : '向这个项目提问…'}
          className="flex-1 border border-border rounded-lg px-3 py-2 text-[12.5px] bg-muted/40 outline-none placeholder:text-muted-foreground/70"
        />
        <button disabled className="w-8 h-8 rounded-lg bg-primary/50 text-primary-foreground flex items-center justify-center shrink-0">
          <Send className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  );
}
