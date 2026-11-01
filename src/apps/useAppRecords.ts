import { useCallback, useEffect, useState } from 'react';
import { listAppRecords, onAppDataChanged, type AppRecord } from '@/services/apps/appData';

/**
 * 一个应用的记录，按页面 / 项目筛。数据变了（本窗口写的、助手写的）都会重新读，
 * 所以页面里的查看窗口和右侧面板永远看到同一份。
 * page：undefined = 所有页面，null = 只看没关联页面的。
 */
export function useAppRecords(appId: string, filter: { page?: string | null; projectId?: string | null } = {}) {
  const [records, setRecords] = useState<AppRecord[]>([]);
  const [loaded, setLoaded] = useState(false);
  const { page, projectId } = filter;
  const reload = useCallback(() => {
    listAppRecords({ appId, page, projectId })
      .then(next => { setRecords(next); setLoaded(true); })
      .catch(() => setLoaded(true));
  }, [appId, page, projectId]);
  useEffect(() => {
    reload();
    return onAppDataChanged(appId, reload);
  }, [appId, reload]);
  return { records, loaded, reload };
}
