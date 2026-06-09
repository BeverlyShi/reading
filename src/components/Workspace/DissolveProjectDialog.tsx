/**
 * DissolveProjectDialog — 解散项目影响预览弹窗（BEV-176 / B-2 · AC4）
 *
 * 三入口（项目列表卡「⋯」/ 工作区顶栏「⋯」/ 内容库主题卡删除 icon）共用此弹窗。
 * 视觉对齐 BEV-144 iOS 告警风：图标徽章 + 居中标题/正文 + 实心红「解散项目」+ 无右上 ✕。
 * 内容「有删有留」：🗑 删除（项目层研究产出）/ ✓ 保留（书/原文/笔记），灰色单色小圆点清单。
 * 研究型额外提示：解散后主题退回「展开研究」。
 */

import { useEffect, useState } from 'react';
import { Trash2 } from 'lucide-react';
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { getDissolveImpact, type DissolveImpact } from '@/services/projectService';

function Dot({ children }: { children: React.ReactNode }) {
  return (
    <li className="flex items-start gap-2 text-[12.5px] leading-relaxed text-muted-foreground">
      <span className="mt-[7px] h-1 w-1 rounded-full bg-muted-foreground/50 shrink-0" />
      <span className="min-w-0">{children}</span>
    </li>
  );
}

export function DissolveProjectDialog({
  projectId,
  open,
  onOpenChange,
  onConfirm,
}: {
  projectId: string | null;
  open: boolean;
  onOpenChange: (v: boolean) => void;
  /** 用户确认解散：父层负责调 dissolveProject + 收尾分叉 + 撤销 toast */
  onConfirm: (impact: DissolveImpact) => void;
}) {
  const [impact, setImpact] = useState<DissolveImpact | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!open || !projectId) { setImpact(null); return; }
    let alive = true;
    setLoading(true);
    getDissolveImpact(projectId)
      .then(r => { if (alive) setImpact(r); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [open, projectId]);

  // 仅"挂主题"的项目解散后退回「展开研究」；用本书建的无主题项目没有主题可退
  const hasTopic = !!impact?.sourceTopicId;
  // 删除组：把各类计数汇成一句人话
  const deleteParts = impact ? [
    impact.synthCount ? `${impact.synthCount} 个归纳节点` : '',
    impact.userNodeCount ? `${impact.userNodeCount} 个你加的 / 派生节点` : '',
    impact.crossEdgeCount ? `${impact.crossEdgeCount} 条跨书连线` : '',
    impact.territoryCount ? `${impact.territoryCount} 块领地 / 综合区` : '',
  ].filter(Boolean) : [];

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent showCloseButton={false} className="gap-0 rounded-2xl p-6 sm:max-w-[420px]">
        <DialogHeader className="items-center gap-3 text-center">
          <div className="flex items-center gap-2.5">
            <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-destructive/10 text-destructive">
              <Trash2 className="h-[18px] w-[18px]" />
            </span>
            <DialogTitle className="text-base font-semibold">
              解散{impact ? `「${impact.name}」` : '项目'}？
            </DialogTitle>
          </div>
          <DialogDescription className="text-center leading-relaxed">
            只清掉你在项目里研究出的产出；书、原文、笔记和每本书自己的画布节点都保留。
          </DialogDescription>
        </DialogHeader>

        <div className="mt-5 space-y-4">
          <div>
            <div className="text-[12px] font-semibold text-foreground/80 mb-1.5">🗑 删除（项目层研究产出）</div>
            <ul className="space-y-1">
              {loading && <Dot>正在统计…</Dot>}
              {!loading && deleteParts.length === 0 && <Dot>暂无研究产出（仅移除空项目）</Dot>}
              {!loading && deleteParts.map((p, i) => <Dot key={i}>{p}</Dot>)}
            </ul>
          </div>
          <div>
            <div className="text-[12px] font-semibold text-foreground/80 mb-1.5">✓ 保留</div>
            <ul className="space-y-1">
              <Dot>每本书的节点（在各自单书画布里）</Dot>
              <Dot>{impact ? `${impact.sourceBookCount} 本来源书` : '来源书'} · 原文 · 笔记 · 高亮（书仍在内容库）</Dot>
            </ul>
          </div>
          {hasTopic && (
            <p className="text-[12px] text-muted-foreground bg-muted/50 rounded-lg px-3 py-2 leading-relaxed">
              解散后，主题「{impact?.name}」退回「展开研究」，可随时再次升级。
            </p>
          )}
        </div>

        <div className="mt-6 flex justify-center gap-3">
          <Button variant="outline" size="lg" className="min-w-[96px] rounded-xl" onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button
            variant="destructive"
            size="lg"
            className="min-w-[96px] rounded-xl bg-destructive text-white hover:bg-destructive/90 dark:bg-destructive dark:hover:bg-destructive/90"
            disabled={!impact}
            onClick={() => { if (impact) onConfirm(impact); }}
          >
            解散项目
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
