/**
 * BootSplash — 收起启动页（index.html 里 React 挂载前就画好的 #boot-splash）。
 *
 * 等首屏要用的数据都到了再淡出：知识库根目录读过一次设置、书库读完（或读失败）、
 * 有根目录时该根的索引建好（或建失败）。顺手读一次根目录、挂一次 useWikiIndex，保证打开的是阅读器这类
 * 不读根、不建索引的页面时也会读到、建好。
 * 最多等 MAX_WAIT_MS，过了照样收，免得哪一步卡住把人挡在启动页外。淡出 320ms 后把节点删掉，组件随之不再渲染任何东西。
 */
import { useCallback, useEffect, useState } from 'react';
import { useWikiStore } from '@/stores/wikiStore';
import { useWikiIndexLoader, useWikiIndexStore } from '@/stores/wikiIndexStore';
import { useBookStore } from '@/stores/bookStore';

const MAX_WAIT_MS = 8000;
const FADE_MS = 320;

function WaitForData({ onReady }: { onReady: () => void }) {
  useWikiIndexLoader();
  useEffect(() => {
    if (!useWikiStore.getState().rootLoaded) void useWikiStore.getState().loadRoot();
  }, []);
  const rootLoaded = useWikiStore(s => s.rootLoaded);
  const root = useWikiStore(s => s.root);
  const indexReady = useWikiIndexStore(s => !root || s.indexedRoot === root || !!s.error);
  const booksReady = useBookStore(s => s.loaded || !!s.error);
  const ready = rootLoaded && indexReady && booksReady;

  useEffect(() => {
    if (ready) onReady();
  }, [ready, onReady]);

  useEffect(() => {
    const timer = setTimeout(onReady, MAX_WAIT_MS);
    return () => clearTimeout(timer);
  }, [onReady]);

  return null;
}

export function BootSplash() {
  const [done, setDone] = useState(() => typeof document === 'undefined' || !document.getElementById('boot-splash'));
  const finish = useCallback(() => {
    const el = document.getElementById('boot-splash');
    if (el && !el.classList.contains('is-leaving')) {
      el.classList.add('is-leaving');
      setTimeout(() => el.remove(), FADE_MS);
    }
    setDone(true);
  }, []);
  return done ? null : <WaitForData onReady={finish} />;
}
