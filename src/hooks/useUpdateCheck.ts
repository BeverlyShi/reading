/**
 * useUpdateCheck.ts — 启动后查一次更新（批 2）
 *
 * 延迟 8 秒再查：启动那几秒在建库、拉列表、起插件通道，不跟它们抢网络与主线程。
 * 发现新版只出一条 toast（不打断正在做的事），用户点「查看」才开弹窗；点过「稍后」
 * 本次会话不再提示——只在内存里记，重开 app 会再问一次。
 *
 * 状态放在 useUpdateStore 里：设置弹窗的手动检查要开同一个 UpdateDialog。
 */

import { useEffect } from 'react';
import { toast } from 'sonner';
import { checkForUpdate } from '@/services/updater';
import { useUpdateStore } from '@/stores/updateStore';
import i18n from '@/i18n';

const CHECK_DELAY_MS = 8000;

export function useUpdateCheck() {
  useEffect(() => {
    const timer = setTimeout(() => {
      void (async () => {
        const found = await checkForUpdate();
        if (!found || useUpdateStore.getState().postponed) return;
        useUpdateStore.getState().showUpdate(found);
        toast(i18n.t('app:update.toast', { version: found.version }), {
          duration: 10000,
          action: { label: i18n.t('app:update.view'), onClick: () => useUpdateStore.getState().setDialogOpen(true) },
        });
      })();
    }, CHECK_DELAY_MS);
    return () => clearTimeout(timer);
  }, []);
}
