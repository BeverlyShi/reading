import { create } from 'zustand';
import * as svc from '@/services/translationService';
import type { Translation, BubbleState } from '@/types/translation';

const BUBBLE_INIT: BubbleState = {
  visible: false,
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
      set({ apiKey: apiKey ?? '' });
    } catch (e) {
      // Keychain access failed (e.g. permission denied) — distinct from "no key set"
      console.error('[keychain] Failed to read API key:', e);
      set({ apiKey: '' });
    }
  },
  setApiKey: async (key) => {
    await svc.saveApiKey(key);
    set({ apiKey: key });
  },
}));
