/**
 * 主题来源标识 chip（BEV-159 / AC9）。从 TopicsView.tsx 拆出，行内出生卡与主视图主题卡共用。
 * 声明的是保护状态而非出处——'user' = 手动管理（AI 不覆盖）。
 */
import { Sparkles, User } from 'lucide-react';
import type { Topic } from '@/types/book';

export function SourceChip({ source }: { source: Topic['source'] }) {
  return source === 'user' ? (
    <span data-source-chip className="inline-flex items-center gap-1 text-[10px] font-semibold text-brand bg-brand/10 rounded-full px-2 py-0.5">
      <User className="h-2.5 w-2.5" /> 手动管理
    </span>
  ) : (
    <span data-source-chip className="inline-flex items-center gap-1 text-[10px] font-semibold text-muted-foreground bg-muted rounded-full px-2 py-0.5">
      <Sparkles className="h-2.5 w-2.5" /> AI 自动归类
    </span>
  );
}
