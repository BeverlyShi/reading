import { useEffect } from 'react';

/**
 * 轻量弹出层（下拉、菜单、弹出框）开着时，整个窗口的拖窗区域临时让出来：拖窗区域里的点击被 Electron
 * 直接拿去拖窗口，页面收不到 pointerdown，弹出层就不知道「点了外面」（2026-11-21）。
 *
 * 原先靠 CSS `.shell-electron:has(弹出层:not([data-closed])) [data-tauri-drag-region]` 做：
 * 根元素上的 `:has()` 让页面里**每插入一个节点**都整页重算一遍样式（大页面打开、打字都付这个代价，
 * 200 节页面一次 60ms）。改成弹出层挂上时在根元素打一个标记，CSS 只认这个属性，开合时才失效一次样式。
 *
 * 放在各弹出层的 Portal 里面：Portal 只在弹出层挂着（打开或退场动画中）时渲染子节点，
 * 所以挂载 = 开着；嵌套的子菜单各计一次，全部卸载才清掉标记。
 */
let open = 0;

function sync(): void {
  if (typeof document === 'undefined') return;
  if (open > 0) document.documentElement.setAttribute('data-popup-open', '');
  else document.documentElement.removeAttribute('data-popup-open');
}

export function YieldDragRegion(): null {
  useEffect(() => {
    open += 1;
    sync();
    return () => {
      open -= 1;
      sync();
    };
  }, []);
  return null;
}
