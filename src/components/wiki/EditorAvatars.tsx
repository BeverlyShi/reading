/**
 * EditorAvatars — 编辑者头像组（问题导向知识库 · 批 2d）
 *
 * 一页被谁编辑过：AI 一枚蓝底 ✨，用户一枚紫底人像，两者都编辑过就两枚叠压。
 * 没有归属记录（两位都为假）时整组不渲染——刚建库、还没对账的页面不该凭空多出个头像。
 */

import { Sparkles, User } from '@/components/ui/icons';
import { useTranslation } from 'react-i18next';
import i18n from '@/i18n';
import type { PageEditors } from '@/services/wiki/pageAttribution';

/** 头像组对应的文案，右栏那行用它；两位都为假时无话可说 */
export function editorsLabel(editors: PageEditors): string | null {
  if (editors.user && editors.ai) return i18n.t('editor:avatars.both');
  if (editors.user) return i18n.t('editor:avatars.user');
  if (editors.ai) return i18n.t('editor:avatars.ai');
  return null;
}

export function EditorAvatars({ editors }: { editors: PageEditors | undefined }) {
  const { t } = useTranslation('editor');
  if (!editors || (!editors.user && !editors.ai)) return null;

  return (
    <div className="flex items-center">
      {editors.user && (
        <span
          title={t('avatars.user')}
          className="size-5 rounded-full bg-type-article text-white flex items-center justify-center ring-2 ring-card"
        >
          <User className="size-3" />
        </span>
      )}
      {editors.ai && (
        <span
          title={t('avatars.ai')}
          className={`size-5 rounded-full bg-primary text-primary-foreground flex items-center justify-center ring-2 ring-card ${editors.user ? '-ml-1.5' : ''}`}
        >
          <Sparkles className="size-3" />
        </span>
      )}
    </div>
  );
}
