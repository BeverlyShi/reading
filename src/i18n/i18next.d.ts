// 以中文资源为类型源：t('不存在的键') 在 tsc 里直接报错。中英键是否对齐由 tests/i18nLocales.test.ts 兜。
import 'i18next';
import type { defaultNS, resources } from './resources';

declare module 'i18next' {
  interface CustomTypeOptions {
    defaultNS: typeof defaultNS;
    resources: (typeof resources)['zh'];
  }
}
