/**
 * EditorAvatars — 编辑者头像组（问题导向知识库 · 批 2d）
 *
 * 一页被谁编辑过：AI 一枚蓝底 ✨，用户一枚紫底人像，两者都编辑过就两枚叠压。
 * 没有归属记录（两位都为假）时整组不渲染——刚建库、还没对账的页面不该凭空多出个头像。
 */

import { Sparkles, User } from 'lucide-react';
import type { PageEditors } from '@/services/wiki/pageAttribution';

/** 头像组对应的文案，右栏那行用它；两位都为假时无话可说 */
export function editorsLabel(editors: PageEditors): string | null {
  if (editors.user && editors.ai) return '你与 AI 都编辑过';
  if (editors.user) return '你编辑过';
  if (editors.ai) return 'AI 编辑';
  return null;
}

export function EditorAvatars({ editors }: { editors: PageEditors | undefined }) {
  if (!editors || (!editors.user && !editors.ai)) return null;

  return (
    <div className="flex items-center">
      {editors.user && (
        <span
          title="你编辑过"
          className="w-5 h-5 rounded-full bg-type-article text-white flex items-center justify-center ring-2 ring-card"
        >
          <User className="h-2.5 w-2.5" />
        </span>
      )}
      {editors.ai && (
        <span
          title="AI 编辑"
          className={`w-5 h-5 rounded-full bg-primary text-primary-foreground flex items-center justify-center ring-2 ring-card ${editors.user ? '-ml-1.5' : ''}`}
        >
          <Sparkles className="h-2.5 w-2.5" />
        </span>
      )}
    </div>
  );
}
