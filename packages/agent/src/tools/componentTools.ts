/**
 * componentTools.ts — save_component：把改好的模块存进用户的「我的组件」（wiki 根下 .reading/components/）。
 *
 * 用户在页面上点「让助手改」后，模型先用 edit_page 改好这一块，再用它把新样式存成组件，
 * 以后能从模块库「我的」里再插入。原来的组件不动；同一个 id 再存是新版本。
 */

import type { ToolDefinition } from '@earendil-works/pi-coding-agent';
import { Type } from 'typebox';

import { saveComponent } from '@reading/core/wiki';

import type { Lang } from '../prompt.js';

export const SAVE_COMPONENT_TOOL = 'save_component';

const DESCRIPTION: Record<Lang, string> = {
  zh: '把一个模块存进用户的「我的组件」，以后能从模块库里再插入。用户让你改页面里的某个模块时，用 edit_page 改好后调用它，name 起一个能看出新样式的名字（如「横向时间线」），base 填原模块 reading-module JSON 里 component.id 对应的组件名加版本（如「时间线 v1」，原模块没有 component 就不填）。用户要你新做一个组件时也用它。',
  en: 'Save a module to the user\'s "Mine" components so it can be inserted again from the module library. When the user asks you to change a module on a page, update it with edit_page first, then call this; give it a name that describes the new style (e.g. "Horizontal timeline") and set base to the original component name plus version (e.g. "Timeline v1"; leave it out if the module had no component). Also use it when the user asks for a brand-new component.',
};

const parameters = Type.Object({
  name: Type.String({ description: '组件名，不超过 120 字' }),
  format: Type.Union([Type.Literal('react'), Type.Literal('html')], { description: '源码格式，推荐 react' }),
  code: Type.String({ description: '模块源码（react 为 JSX/TSX，html 为 HTML 文档或片段）' }),
  base: Type.Optional(Type.String({ description: '改自哪个组件，如「时间线 v1」' })),
  id: Type.Optional(Type.String({ description: '已有组件的 id：给了就存成它的新版本；不给就新建' })),
});

export function saveComponentTool(lang: Lang, wikiRoot: string): ToolDefinition {
  return {
    name: SAVE_COMPONENT_TOOL,
    label: SAVE_COMPONENT_TOOL,
    description: DESCRIPTION[lang],
    parameters,
    async execute(_toolCallId, params) {
      const p = params as { name: string; format: 'react' | 'html'; code: string; base?: string; id?: string };
      const stored = await saveComponent(wikiRoot, {
        id: p.id,
        name: p.name,
        base: p.base,
        attrs: { version: 1, title: p.name, format: p.format, [p.format === 'react' ? 'code' : 'html']: p.code },
      });
      const result = { id: stored.id, name: stored.name, version: stored.version, base: stored.base ?? null };
      return { content: [{ type: 'text', text: JSON.stringify(result) }], details: { tool: SAVE_COMPONENT_TOOL, result } };
    },
  } as ToolDefinition;
}
