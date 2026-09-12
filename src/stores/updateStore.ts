/**
 * updateStore — 自动更新的那点共享状态
 *
 * UpdateDialog 全 app 只挂一份（在 App.tsx），但有两处要打开它：启动后的静默检查
 * （useUpdateCheck 的 toast「查看」）和 API 设置弹窗里「关于」那节的手动检查。
 * 两边都往这个 store 里放 update 对象、翻 dialogOpen，省掉把状态往下穿的功夫。
 *
 * postponed 是「本次会话已被推掉」，只活在内存里：重开 app 会再提示一次。
 */
import { create } from 'zustand';
import type { Update } from '@tauri-apps/plugin-updater';

interface UpdateStore {
  /** 待安装的新版本，null = 还没查到 */
  update: Update | null;
  dialogOpen: boolean;
  /** 用户点过「稍后」：本次会话不再自动提示 */
  postponed: boolean;
  setDialogOpen: (open: boolean) => void;
  /** 查到新版：存下来并按需直接开窗（手动检查是立刻开，静默检查先出 toast） */
  showUpdate: (update: Update, openDialog?: boolean) => void;
  postpone: () => void;
}

export const useUpdateStore = create<UpdateStore>((set) => ({
  update: null,
  dialogOpen: false,
  postponed: false,
  setDialogOpen: (dialogOpen) => set({ dialogOpen }),
  showUpdate: (update, openDialog = false) =>
    set(openDialog ? { update, dialogOpen: true } : { update }),
  postpone: () => set({ postponed: true }),
}));
