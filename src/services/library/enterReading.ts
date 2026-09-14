/**
 * enterReading — 进入阅读一份资料时的非导航副作用。
 *
 * 整屏阅读（App 的 openBookFromSidebar，导航之前）与嵌入阅读器（首次挂载时）共用这一处，
 * 两条入口对「打开过」的认定保持一致。只放无交互的动作：弹窗、确认、能不能进阅读器的门槛
 * 归各自的入口管。
 */

import { useBookStore } from '@/stores/bookStore';

export function enterReading(bookId: string): void {
  // 点了就算读过（未读红点消失）
  useBookStore.getState().markOpened(bookId);
}
