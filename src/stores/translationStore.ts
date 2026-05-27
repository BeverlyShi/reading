import { create } from 'zustand';
import * as svc from '@/services/translationService';
import type { Translation, BubbleState } from '@/types/translation';

const BUBBLE_INIT: BubbleState = {
  visible: false,
  showActionBar: false,
  x: 0, y: 0, yBottom: 0,
  selectedText: '',
  cfiRange: '',
  contextSentence: '',
  result: null,
  loading: false,
  error: null,
  savedId: null,
};

interface TranslationStore {
  bookTranslations: Translation[];
  allTranslations: Translation[];
  bubble: BubbleState;
  apiKey: string;

  loadBookTranslations: (bookId: string) => Promise<void>;
  loadAllTranslations: () => Promise<void>;
  save: (params: Parameters<typeof svc.saveTranslation>[0]) => Promise<Translation>;
  remove: (id: string) => Promise<void>;

  setBubble: (patch: Partial<BubbleState>) => void;
  closeBubble: () => void;

  loadApiKey: () => Promise<void>;
  setApiKey: (key: string) => Promise<void>;
}

export const useTranslationStore = create<TranslationStore>((set) => ({
  bookTranslations: [],
  allTranslations: [],
  bubble: { ...BUBBLE_INIT },
  apiKey: '',

  loadBookTranslations: async (bookId) => {
    const bookTranslations = await svc.getBookTranslations(bookId);
    set({ bookTranslations });
  },

  loadAllTranslations: async () => {
    const allTranslations = await svc.getAllTranslations();
    set({ allTranslations });
  },

  save: async (params) => {
    const t = await svc.saveTranslation(params);
    set(s => ({
      bookTranslations: [t, ...s.bookTranslations],
      allTranslations:  [t, ...s.allTranslations],
    }));
    return t;
  },

  remove: async (id) => {
    await svc.deleteTranslation(id);
    set(s => ({
      bookTranslations: s.bookTranslations.filter(t => t.id !== id),
      allTranslations:  s.allTranslations.filter(t => t.id !== id),
    }));
  },

  setBubble: (patch) => set(s => ({ bubble: { ...s.bubble, ...patch } })),
  closeBubble: () => set({ bubble: { ...BUBBLE_INIT } }),

  loadApiKey: async () => {
    try {
      const apiKey = await svc.getApiKey();
      // 只有拿到非空值才更新 store，避免 Keychain 偶发失败时把内存中的有效 key 覆盖成空
      if (apiKey) {
        set({ apiKey });
      }
    } catch (e) {
      console.error('[keychain] Failed to read API key:', e);
      // 不覆盖 store，保留上次成功加载的值
    }
  },
  setApiKey: async (key) => {
    await svc.saveApiKey(key);
    set({ apiKey: key });
  },
}));
