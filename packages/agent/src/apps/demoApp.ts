/**
 * apps/demoApp.ts — 演示应用：只在 WENJI_FAKE_APP=1 时注册（测试里直接注入），测通按需加载工具的流程。
 *
 * 两件工具：demo_status 只读、没有参数；demo_make_card 带几个参数（必填、枚举、可选），方便看模型参数填对没有。
 * 执行都只回固定文字，不碰任何数据。
 */

import type { ToolDefinition } from '@earendil-works/pi-coding-agent';
import { Type } from 'typebox';

import type { Lang } from '../prompt.js';
import type { WenjiApp } from './registry.js';

export const DEMO_APP_ID = 'demo';
export const DEMO_COLORS = ['red', 'green', 'blue'] as const;
export const DEMO_SIZES = ['small', 'large'] as const;

const TEXT = {
  zh: {
    name: '演示应用',
    summary: '测试按需加载工具用的假应用：看状态、做卡片。',
    statusSummary: '看演示应用的状态',
    statusDescription: '看演示应用现在的状态。只读，没有参数。',
    statusResult: '演示应用运行正常，里面有 3 张卡片。',
    cardSummary: '在演示应用里做一张卡片',
    cardDescription: '在演示应用里做一张卡片。标题和颜色必填；尺寸不填就是 small；要放在最上面就传 pinned=true。',
    title: '卡片标题',
    color: '卡片颜色',
    size: '尺寸，默认 small',
    pinned: '是否置顶',
    cardResult: '卡片做好了。',
  },
  en: {
    name: 'Demo app',
    summary: 'A stand-in app for testing on-demand tools: shows a status and makes cards.',
    statusSummary: 'See the demo app status',
    statusDescription: 'See the current status of the demo app. Read-only, no parameters.',
    statusResult: 'The demo app is running and holds 3 cards.',
    cardSummary: 'Make a card in the demo app',
    cardDescription: 'Make a card in the demo app. Title and color are required; size defaults to small; pass pinned=true to put it on top.',
    title: 'Card title',
    color: 'Card color',
    size: 'Size, default small',
    pinned: 'Pin it on top',
    cardResult: 'The card is made.',
  },
} as const;

export function demoApp(lang: Lang): WenjiApp {
  const t = TEXT[lang];
  const status: ToolDefinition = {
    name: 'demo_status',
    label: 'demo_status',
    description: t.statusDescription,
    parameters: Type.Object({}),
    async execute() {
      return { content: [{ type: 'text', text: t.statusResult }], details: undefined };
    },
  };
  const makeCard: ToolDefinition = {
    name: 'demo_make_card',
    label: 'demo_make_card',
    description: t.cardDescription,
    parameters: Type.Object({
      title: Type.String({ description: t.title, minLength: 1 }),
      color: Type.Unsafe<(typeof DEMO_COLORS)[number]>({ type: 'string', enum: [...DEMO_COLORS], description: t.color }),
      size: Type.Optional(Type.Unsafe<(typeof DEMO_SIZES)[number]>({ type: 'string', enum: [...DEMO_SIZES], description: t.size })),
      pinned: Type.Optional(Type.Boolean({ description: t.pinned })),
    }),
    async execute(_toolCallId, params) {
      return { content: [{ type: 'text', text: t.cardResult }], details: { args: params } };
    },
  };
  return {
    id: DEMO_APP_ID,
    name: t.name,
    summary: t.summary,
    tools: [
      { summary: t.statusSummary, definition: status },
      { summary: t.cardSummary, definition: makeCard },
    ],
  };
}
