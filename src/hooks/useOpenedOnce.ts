import { useState } from 'react';

/**
 * 一旦开过就一直为 true：按需加载的弹窗第一次打开才挂上，之后一直挂着，
 * 关闭动画和里面的状态都不丢。
 */
export function useOpenedOnce(open: boolean): boolean {
  const [opened, setOpened] = useState(open);
  if (open && !opened) setOpened(true);
  return opened || open;
}
