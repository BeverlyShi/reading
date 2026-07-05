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
  /** 唯一数据源：所有翻译记录 */
  allTranslations: Translation[];
  bubble: BubbleState;
  apiKey: string;

  /** 加载全部翻译记录（词库页用；阅读器初始化用 loadBookTranslations，避免全表 IO） */
  loadAllTranslations: () => Promise<void>;
  /** 按书加载翻译并合并进单一数据源（阅读器打开时用，只查本书的行） */
  loadBookTranslations: (bookId: string) => Promise<void>;
  save: (params: Parameters<typeof svc.saveTranslation>[0]) => Promise<Translation>;
  remove: (id: string) => Promise<void>;

  setBubble: (patch: Partial<BubbleState>) => void;
  closeBubble: () => void;

  loadApiKey: () => Promise<void>;
  setApiKey: (key: string) => Promise<void>;
}

export const useTranslationStore = create<TranslationStore>((set) => ({
  allTranslations: [],
  bubble: { ...BUBBLE_INIT },
  apiKey: '',

  loadAllTranslations: async () => {
    const allTranslations = await svc.getAllTranslations();
    set({ allTranslations });
  },

  loadBookTranslations: async (bookId) => {
    const rows = await svc.getBookTranslations(bookId);
    // 合并而非替换：本书的行以库为准，其他书已加载的行保留（allTranslations 仍是唯一数据源）
    set(s => ({
      allTranslations: [...rows, ...s.allTranslations.filter(t => t.bookId !== bookId)],
    }));
  },

  save: async (params) => {
    const t = await svc.saveTranslation(params);
    set(s => ({
      allTranslations: [t, ...s.allTranslations],
    }));
    return t;
  },

  remove: async (id) => {
    await svc.deleteTranslation(id);
    set(s => ({
      allTranslations: s.allTranslations.filter(t => t.id !== id),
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
