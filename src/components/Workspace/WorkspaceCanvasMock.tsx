/**
 * WorkspaceCanvasMock — 右栏画布（B-1 mock，视觉对齐 ConversationCanvas）
 * 画布头部工具条按状态切动作按钮：
 *   独立书读书页 →「加入项目」(升级建项目 + toast)
 *   项目读书页   →「看全景」(setView('pano'))
 *   项目看全景   →「加入更多书籍节点」+ 顶部范围提示「想专注阅读 ↩」
 *   空项目       →「导入内容」
 * B-2 替换为真实 ConversationCanvas（接真实/多书画布数据）。
 */

import { Sparkles, Plus, Maximize, Download, CornerDownLeft } from 'lucide-react';
import { toast } from 'sonner';
import {
  useWorkspaceLayout,
  useCurrentMockBook,
  useBookSwitcherOptions,
  useWorkspaceMockStore,
} from '@/stores/workspaceMockStore';

function NodeCard({ title, tag, desc, accent = false }: { title: string; tag: string; desc: string; accent?: boolean }) {
  return (
    <div className={`w-[172px] rounded-xl border bg-card px-3 py-2.5 shadow-sm ${accent ? 'border-indigo-400' : 'border-border'}`}>
      <div className="flex items-center gap-1.5 mb-1">
        <span className={`w-1.5 h-1.5 rounded-full ${accent ? 'bg-indigo-500' : 'bg-indigo-400'}`} />
        <span className="text-[12px] font-bold leading-tight flex-1 min-w-0">{title}</span>
        <span className={`text-[8.5px] font-bold rounded-full px-1.5 py-0.5 ${accent ? 'bg-indigo-50 text-indigo-600' : 'bg-muted text-muted-foreground'}`}>{tag}</span>
      </div>
      <div className="text-[10px] leading-snug text-muted-foreground">{desc}</div>
    </div>
  );
}

export function WorkspaceCanvasMock() {
  const { mode, view } = useWorkspaceLayout();
  const book = useCurrentMockBook();
  const sources = useBookSwitcherOptions();
  const setView = useWorkspaceMockStore(s => s.setView);
  const focusBook = useWorkspaceMockStore(s => s.focusBook);
  const promote = useWorkspaceMockStore(s => s.promoteTopicToProject);
  const topicName = useWorkspaceMockStore(s => s.currentTopicName);

  const reading = view === 'read';

  // 画布头动作按钮
  let actionBtn: React.ReactNode = null;
  if (mode === 'blank') {
    actionBtn = (
      <button onClick={() => toast.info('导入内容（mock）')} className="inline-flex items-center gap-1.5 text-[11.5px] font-semibold rounded-lg px-2.5 py-1.5 bg-primary text-primary-foreground hover:bg-primary/90">
        <Plus className="h-3.5 w-3.5" /> 导入内容
      </button>
    );
  } else if (mode === 'book') {
    actionBtn = (
      <button
        onClick={() => { const name = promote(topicName); toast.success(`已升级为研究项目「${name}」`); }}
        className="inline-flex items-center gap-1.5 text-[11.5px] font-semibold rounded-lg px-2.5 py-1.5 bg-primary text-primary-foreground hover:bg-primary/90"
      >
        <Plus className="h-3.5 w-3.5" /> 加入项目
      </button>
    );
  } else if (reading) {
    actionBtn = (
      <button onClick={() => setView('pano')} className="inline-flex items-center gap-1.5 text-[11.5px] font-semibold rounded-lg px-2.5 py-1.5 bg-primary text-primary-foreground hover:bg-primary/90">
        <Maximize className="h-3.5 w-3.5" /> 看全景
      </button>
    );
  } else {
    actionBtn = (
      <button onClick={() => toast.info('加入更多书籍节点（mock）')} className="inline-flex items-center gap-1.5 text-[11.5px] font-semibold rounded-lg px-2.5 py-1.5 bg-primary text-primary-foreground hover:bg-primary/90">
        <Plus className="h-3.5 w-3.5" /> 加入更多书籍节点
      </button>
    );
  }

  return (
    <div className="h-full relative bg-[radial-gradient(circle_at_1px_1px,var(--color-border)_1px,transparent_0)] [background-size:24px_24px]">
      {/* 画布头工具条 */}
      <div className="absolute top-0 inset-x-0 h-11 z-10 flex items-center gap-2 px-3 bg-gradient-to-b from-background via-background/90 to-transparent">
        <span className="text-[13px] font-bold">画布</span>
        {mode === 'proj' && !reading && (
          <span className="text-[11px] text-muted-foreground inline-flex items-center gap-1.5">
            纵观整个项目 · 综合所有书
            <button onClick={() => focusBook(sources[0]?.id ?? book?.id ?? '')} className="text-violet-600 font-semibold inline-flex items-center gap-0.5 hover:underline">
              想专注阅读 <CornerDownLeft className="h-3 w-3" />
            </button>
          </span>
        )}
        <span className="flex-1" />
        {actionBtn}
      </div>

      {/* 画布体 */}
      <div className="absolute inset-0 pt-11 overflow-hidden">
        {mode === 'blank' ? (
          <div className="h-full flex items-center justify-center">
            <div className="text-center text-muted-foreground">
              <div className="mx-auto mb-3 w-11 h-11 rounded-full bg-amber-50 flex items-center justify-center">
                <Download className="h-5 w-5 text-amber-500" />
              </div>
              <p className="text-[12px] max-w-[220px] leading-relaxed">
                画布还空着。先和 AI 发散出<span className="text-amber-600 font-semibold">未接地</span>想法，再导入内容接地。
              </p>
            </div>
          </div>
        ) : reading ? (
          // 读书页：单本书的几个节点
          <div className="h-full flex flex-col items-center justify-center gap-3 px-6">
            <NodeCard accent title="电子设备屏幕影响" tag="核心概念" desc="蓝光与持续心理刺激，导致忙碌大脑三大症状恶化。" />
            <NodeCard title="蓝光扰乱昼夜节律" tag="节点" desc="蓝光欺骗视交叉上核，抑制褪黑素。" />
            <NodeCard title="根本解决方案" tag="节点" desc="睡前 30–60 分钟让电子屏幕从眼前物理消失。" />
          </div>
        ) : (
          // 看全景：多块领地 + 综合区
          <div className="h-full p-6 flex items-center justify-center">
            <div className="grid grid-cols-3 gap-4 w-full max-w-[560px]">
              {sources.slice(0, 3).map(s => (
                <div key={s.id} className="rounded-xl border border-border/70 bg-card/40 p-3 min-h-[140px]">
                  <div className="text-[11px] font-bold text-foreground/80 mb-2 flex items-center justify-between">
                    《{s.title.length > 7 ? s.title.slice(0, 6) + '…' : s.title}》
                    <button onClick={() => focusBook(s.id)} className="text-[10px] text-violet-600 hover:underline">阅读这本</button>
                  </div>
                  <div className="space-y-1.5">
                    <div className="text-[10px] rounded-md bg-card border border-border px-2 py-1.5 shadow-sm">核心主张</div>
                    <div className="text-[10px] rounded-md bg-card border border-border px-2 py-1.5 shadow-sm">论点 · 证据</div>
                  </div>
                </div>
              ))}
              <div className="col-span-3 flex justify-center -mt-1">
                <div className="rounded-xl border border-violet-300 bg-violet-50 px-3 py-2 inline-flex items-center gap-1.5">
                  <Sparkles className="h-3.5 w-3.5 text-violet-600" />
                  <span className="text-[11px] font-bold text-violet-700">跨书归纳：屏幕 → 节律 → 注意力</span>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
