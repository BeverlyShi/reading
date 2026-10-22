/** 图表按需运行时 /module-runtime/chart.js：在 react.js 之后加载，React 系依赖由构建插件改成从 react.js 取，不另带一份。 */
import * as Recharts from 'recharts';
import * as Chart from '@/components/ui/chart';

declare global {
  interface Window {
    ReadingReactRuntime: { registerModule: (name: string, exports: unknown) => void; requireModule: (name: string) => unknown };
  }
}

window.ReadingReactRuntime.registerModule('recharts', Recharts);
window.ReadingReactRuntime.registerModule('@/components/ui/chart', Chart);
