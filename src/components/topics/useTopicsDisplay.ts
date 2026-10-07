/**
 * useTopicsDisplay — 主题首页显示偏好（topicsDisplayPrefs）的 React 外壳：每次改动立刻落 localStorage。
 */
import { useCallback, useState } from 'react';
import type { QuestionStatus } from '@/services/wiki/frontmatter';
import {
  defaultTopicsDisplay, readTopicsDisplay, writeTopicsDisplay,
  type TopicsDisplayPrefs,
} from '@/services/topics/topicsDisplayPrefs';

export function useTopicsDisplay() {
  const [prefs, setPrefs] = useState<TopicsDisplayPrefs>(readTopicsDisplay);

  const update = useCallback((patch: (prev: TopicsDisplayPrefs) => Partial<TopicsDisplayPrefs>) => {
    setPrefs(prev => {
      const next = { ...prev, ...patch(prev) };
      writeTopicsDisplay(next);
      return next;
    });
  }, []);

  const toggleCollapsed = useCallback((status: QuestionStatus) => {
    update(prev => ({ collapsed: { ...prev.collapsed, [status]: !prev.collapsed[status] } }));
  }, [update]);

  /** 某组若收起就展开（新建 / 改状态到这一组后要让一闪高亮看得见） */
  const expand = useCallback((status: QuestionStatus) => {
    update(prev => (prev.collapsed[status] ? { collapsed: { ...prev.collapsed, [status]: false } } : {}));
  }, [update]);

  const reset = useCallback(() => update(() => defaultTopicsDisplay()), [update]);

  return { prefs, update, toggleCollapsed, expand, reset };
}
