import { create } from 'zustand';
import * as svc from '@/services/bookService';
import { READER_SETTINGS_DEFAULTS } from '@/types/book';
import type { ReaderSettings } from '@/types/book';

interface SettingsStore {
  reader: ReaderSettings;
  loaded: boolean;
  load: () => Promise<void>;
  update: (patch: Partial<ReaderSettings>) => Promise<void>;
}

export const useSettingsStore = create<SettingsStore>((set) => ({
  reader: { ...READER_SETTINGS_DEFAULTS },
  loaded: false,

  load: async () => {
    const reader = await svc.getReaderSettings();
    set({ reader, loaded: true });
  },

  update: async (patch) => {
    set(s => ({ reader: { ...s.reader, ...patch } }));
    await svc.saveReaderSettings(patch);
  },
}));
