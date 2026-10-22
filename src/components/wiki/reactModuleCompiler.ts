import { transform } from 'sucrase';
import { compile } from 'tailwindcss';
import themeCss from 'tailwindcss/theme.css?raw';
import preflightCss from 'tailwindcss/preflight.css?raw';
// shadcn 组件靠它的自定义变体（data-horizontal / data-open 等，Base UI 写的是 data-orientation 这类属性）和手风琴动画关键帧
import shadcnCss from './moduleShadcn.css?raw';
import appCss from '@/App.css?raw';
import i18n from '@/i18n';
import { MODULE_HTML_LIMIT } from '@/services/wiki/interactiveModule';
import { moduleRuntimesFor } from '@reading/core/wikiModuleSpec';
import { moduleImportPaths } from '@reading/core/tools/moduleCheck';

// 已提供组件的完整类名和粘贴源码一起编译，不依赖宿主构建时是否扫描到用户代码。
const componentSources = import.meta.glob<string>(['../ui/*.tsx', '../reui/timeline.tsx', '../reui/stepper.tsx'], { query: '?raw', import: 'default', eager: true });
const baseCandidates = Object.values(componentSources).join('\n').match(/[^\s"'`]+/g) ?? [];
const tokens = appCss.match(/@theme inline\s*\{[\s\S]*?\}/)?.[0] ?? '';
const variables = appCss.match(/:root\s*\{[\s\S]*?\}/)?.[0] ?? '';

export interface CompiledReactModule {
  code: string;
  css: string;
  /** 需要在 react.js 之后加载的按需运行时（core 的 MODULE_ON_DEMAND 键名，如 'chart'） */
  runtimes: string[];
}

export async function compileReactModule(source: string): Promise<CompiledReactModule> {
  if (new TextEncoder().encode(source).byteLength > MODULE_HTML_LIMIT) throw new Error(i18n.t('editor:module.codeTooLarge'));
  const { code } = transform(source, {
    transforms: ['typescript', 'jsx', 'imports'],
    jsxRuntime: 'automatic',
    production: true,
    keepUnusedImports: true,
    filePath: i18n.t('editor:module.virtualFile'),
  });
  const runtimes = moduleRuntimesFor(await moduleImportPaths(source));
  // 每次使用独立 builder，避免编辑许多模块后候选样式无限累积。
  const styles = await compile(`${themeCss}\n${preflightCss}\n${shadcnCss}\n${tokens}\n${variables}\n@tailwind utilities;`);
  // 上下不留内边距：模块没有外框，内容紧接上下文正文；左右 16px 保留给组件阴影、圆点这类贴边元素
  const css = styles.build([...baseCandidates, ...source.match(/[^\s"'`]+/g) ?? []])
    + '\nbody{padding:0 16px;background:var(--background);color:var(--foreground);font-family:ui-sans-serif,system-ui,sans-serif}';
  return {
    code: `(() => { try { const module = { exports: {} };\n(function(module, exports, require) {\n${code}\n})(module, module.exports, window.ReadingReactRuntime.requireModule);\nwindow.ReadingReactRuntime.renderModule(module.exports); } catch (error) { window.dispatchEvent(new ErrorEvent('error', { message: error instanceof Error ? error.message : String(error) })); } })();`,
    css,
    runtimes,
  };
}
