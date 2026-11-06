/**
 * NewPageMenu — 主题文件树「+」下拉里新建页面的部分。用户创建的内容只有一类页面，点了直接建。
 * 落盘、开标签、提示归调用方。
 */

import { FilePlus } from '@/components/ui/icons';
import { useTranslation } from 'react-i18next';
import { DropdownMenuItem } from '@/components/ui/dropdown-menu';
import { MENU_ITEM } from '@/components/topics/TopicActionsMenu';

export interface NewPageActions {
  onNewSummary: () => void;
}

export function NewPageItems({ actions }: { actions: NewPageActions }) {
  const { t } = useTranslation('map');
  return (
    <DropdownMenuItem className={MENU_ITEM} onClick={actions.onNewSummary}>
      <FilePlus aria-hidden="true" className="size-3" /><span className="flex-1">{t('drawer.newSummary')}</span>
    </DropdownMenuItem>
  );
}
