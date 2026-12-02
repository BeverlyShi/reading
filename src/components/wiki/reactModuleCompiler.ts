import { transform } from 'sucrase';
import { compile } from 'tailwindcss';
import themeCss from 'tailwindcss/theme.css?raw';
import preflightCss from 'tailwindcss/preflight.css?raw';
// shadcn 组件靠它的自定义变体（data-horizontal / data-open 等，Base UI 写的是 data-orientation 这类属性）和手风琴动画关键帧
import shadcnCss from './moduleShadcn.css?raw';
// 模块里常用的入场 / 切换 / 盖章 / 呼吸动效类（module-rise 等）
import motionCss from './moduleMotion.css?raw';
import appCss from '@/App.css?raw';
import i18n from '@/i18n';
import { MODULE_HTML_LIMIT } from '@/services/wiki/interactiveModule';
import { moduleRuntimesFor } from '@reading/core/wikiModuleSpec';
import { moduleImportPaths } from '@reading/core/tools/moduleCheck';

// 已提供组件的完整类名和粘贴源码一起编译，不依赖宿主构建时是否扫描到用户代码。
// 学习组件（@/components/plan）的界面写在 modulePlanKit.tsx 里，同样要扫。
const componentSources = import.meta.glob<string>(['../ui/*.tsx', '../reui/timeline.tsx', '../reui/stepper.tsx', './modulePlanKit.tsx'], { query: '?raw', import: 'default', eager: true });
/**
 * 从源码里切 Tailwind 候选类名。按引号切会把 `[&_line[stroke='#ccc']]:stroke-border/50` 这类带另一种引号的
 * 任意值类切碎（shadcn 图表容器的网格线、坐标字样式全靠它们），所以三种切法取并集：任何引号都切、只切双引号、只切单引号。
 * 切出来的无效候选 Tailwind 会忽略。
 */
function classCandidates(text: string): string[] {
  return [
    ...text.match(/[^\s"'`]+/g) ?? [],
    ...text.match(/[^\s"`]+/g) ?? [],
    ...text.match(/[^\s'`]+/g) ?? [],
  ];
}

const baseCandidates = classCandidates(Object.values(componentSources).join('\n'));

/** 从 at-rule 开头（如 `@theme`）起按花括号配对，取出整段（含外层花括号）。正则的非贪婪匹配会停在第一个内层 `}`。 */
function cssBlocks(css: string, start: RegExp): string[] {
  const blocks: string[] = [];
  for (const match of css.matchAll(new RegExp(start.source, 'g'))) {
    const open = css.indexOf('{', match.index);
    if (open < 0) continue;
    let depth = 0;
    for (let i = open; i < css.length; i++) {
      if (css[i] === '{') depth++;
      else if (css[i] === '}' && --depth === 0) {
        blocks.push(css.slice(match.index, i + 1));
        break;
      }
    }
  }
  return blocks;
}

// App.css 里模块要用的部分：全部 @theme（颜色、圆角、阴影的 inline 段，字体与具名字号 text-ui / text-meta 的非 inline 段）、
// :root 变量，以及 base 层的全局边框色 / 图标线宽。不整份带：其余是 app 自己的界面样式。
const tokens = cssBlocks(appCss, /@theme\b/).join('\n');
const variables = cssBlocks(appCss, /:root\s*\{/).join('\n');
// base 层去掉外壳再放：iframe 里的 preflight 不在 cascade layer 里，层内规则会被它的 `border: 0 solid`（边框色回到 currentColor）压过
const appBase = cssBlocks(appCss, /@layer base\s*\{/).map(block => block.slice(block.indexOf('{') + 1, -1)).join('\n');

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
  const styles = await compile(`${themeCss}\n${preflightCss}\n${appBase}\n${shadcnCss}\n${motionCss}\n${tokens}\n${variables}\n@tailwind utilities;`);
  // 上下不留内边距：模块没有外框，内容紧接上下文正文；左右 16px 保留给组件阴影、圆点这类贴边元素
  const css = styles.build([...baseCandidates, ...classCandidates(source)])
    + '\nbody{padding:0 16px;background:var(--background);color:var(--foreground);font-family:-apple-system,BlinkMacSystemFont,"PingFang SC","Hiragino Sans GB","Microsoft YaHei","Segoe UI",sans-serif}';
  return {
    code: `(() => { try { const module = { exports: {} };\n(function(module, exports, require) {\n${code}\n})(module, module.exports, window.ReadingReactRuntime.requireModule);\nwindow.ReadingReactRuntime.renderModule(module.exports); } catch (error) { window.dispatchEvent(new ErrorEvent('error', { message: error instanceof Error ? error.message : String(error) })); } })();`,
    css,
    runtimes,
  };
}
