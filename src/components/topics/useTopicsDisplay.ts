/**
 * useTopicsDisplay — 主题首页显示偏好（topicsDisplayPrefs）的 React 外壳：每次改动立刻落 localStorage。
 */
import { useCallback, useState } from 'react';
import {
  readTopicsDisplay, writeTopicsDisplay,
  type TopicsDisplayPrefs,
} from '@/services/topics/topicsDisplayPrefs';

export function useTopicsDisplay() {
  const [prefs, setPrefs] = useState<TopicsDisplayPrefs>(readTopicsDisplay);

  const update = useCallback((patch: Partial<TopicsDisplayPrefs>) => {
    setPrefs(prev => {
      const next = { ...prev, ...patch };
      writeTopicsDisplay(next);
      return next;
    });
  }, []);

  return { prefs, update };
}
