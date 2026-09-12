/**
 * Book — 3D 立体书封面。
 *
 * 从 Inspira UI 的 Vue 组件移植（https://registry.inspira-ui.com/book.json，MIT）：
 * 纯 Tailwind 3D 变换 + 一个书脊反光的渐变叠层，零依赖，悬停时向左翻 30°。
 *
 * 正面默认是 22 色（外加一档浅色 paper）里的一档渐变加 children（书名/作者），文字色跟着色档走；
 * 传了 cover 就整块铺封面图，
 * 书脊、厚度、阴影、悬停旋转都不变。overlay 是压在封面图之上的自由层（渐变、角标），
 * 有没有 cover 都会渲染。
 *
 * 尺寸档 xs→xl 只管书的宽度、书脊位移与正反面的内边距，高度由 3:4 的宽高比推出来。
 */

import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

export const BOOK_RADIUS_MAP = {
  sm: 'rounded-sm',
  md: 'rounded-md',
  lg: 'rounded-lg',
  xl: 'rounded-xl',
} as const;

export const BOOK_SIZE_MAP = {
  xs: { width: '144px', spineTranslation: '116px', padding: 'p-4' },
  sm: { width: '180px', spineTranslation: '152px', padding: 'p-6' },
  md: { width: '220px', spineTranslation: '192px', padding: 'p-6' },
  lg: { width: '260px', spineTranslation: '232px', padding: 'p-6' },
  xl: { width: '300px', spineTranslation: '272px', padding: 'p-6' },
} as const;

// 背面那圈投影按 xs→xl 各减半：书封在浅色书架上只要一层轻托，原来的尺寸压得太重
export const BOOK_SHADOW_SIZE_MAP = {
  xs: '-2px 0 6.5px 2px var(--shadowColor)',
  sm: '-2.5px 0 8px 2.5px var(--shadowColor)',
  md: '-3.5px 0 12.5px 3.5px var(--shadowColor)',
  lg: '-5px 0 17.5px 5px var(--shadowColor)',
  xl: '-6px 0 22.5px 6px var(--shadowColor)',
} as const;

export const BOOK_COLOR_MAP = {
  slate: { from: 'from-slate-900', to: 'to-slate-700', text: 'text-white' },
  gray: { from: 'from-gray-900', to: 'to-gray-700', text: 'text-white' },
  zinc: { from: 'from-zinc-900', to: 'to-zinc-700', text: 'text-white' },
  neutral: { from: 'from-neutral-900', to: 'to-neutral-700', text: 'text-white' },
  stone: { from: 'from-stone-900', to: 'to-stone-700', text: 'text-white' },
  red: { from: 'from-red-900', to: 'to-red-700', text: 'text-white' },
  orange: { from: 'from-orange-900', to: 'to-orange-700', text: 'text-white' },
  amber: { from: 'from-amber-900', to: 'to-amber-700', text: 'text-white' },
  yellow: { from: 'from-yellow-900', to: 'to-yellow-700', text: 'text-white' },
  lime: { from: 'from-lime-900', to: 'to-lime-700', text: 'text-white' },
  green: { from: 'from-green-900', to: 'to-green-700', text: 'text-white' },
  emerald: { from: 'from-emerald-900', to: 'to-emerald-700', text: 'text-white' },
  teal: { from: 'from-teal-900', to: 'to-teal-700', text: 'text-white' },
  cyan: { from: 'from-cyan-900', to: 'to-cyan-700', text: 'text-white' },
  sky: { from: 'from-sky-900', to: 'to-sky-700', text: 'text-white' },
  blue: { from: 'from-blue-900', to: 'to-blue-700', text: 'text-white' },
  indigo: { from: 'from-indigo-900', to: 'to-indigo-700', text: 'text-white' },
  violet: { from: 'from-violet-900', to: 'to-violet-700', text: 'text-white' },
  purple: { from: 'from-purple-900', to: 'to-purple-700', text: 'text-white' },
  fuchsia: { from: 'from-fuchsia-900', to: 'to-fuchsia-700', text: 'text-white' },
  pink: { from: 'from-pink-900', to: 'to-pink-700', text: 'text-white' },
  rose: { from: 'from-rose-900', to: 'to-rose-700', text: 'text-white' },
  // 纸色：唯一的浅色档，配深色字（资料库里没有封面的书用它）
  paper: { from: 'from-neutral-300', to: 'to-neutral-100', text: 'text-neutral-900' },
} as const;

export type BookColor = keyof typeof BOOK_COLOR_MAP;
export type BookSize = keyof typeof BOOK_SIZE_MAP;
export type BookRadius = keyof typeof BOOK_RADIUS_MAP;
export type BookShadowSize = keyof typeof BOOK_SHADOW_SIZE_MAP;

/** 书脊那道纸页反光：正面左侧压一层明暗交替的渐变，让「一叠纸」立起来 */
const SPINE_SHEEN = 'linear-gradient(90deg, hsla(0, 0%, 100%, 0), hsla(0, 0%, 100%, 0) 12%, hsla(0, 0%, 100%, .25) 29.25%, hsla(0, 0%, 100%, 0) 50.5%, hsla(0, 0%, 100%, 0) 75.25%, hsla(0, 0%, 100%, .25) 91%, hsla(0, 0%, 100%, 0)), linear-gradient(90deg, rgba(0, 0, 0, .03), rgba(0, 0, 0, .1) 12%, transparent 30%, rgba(0, 0, 0, .02) 50%, rgba(0, 0, 0, .2) 73.5%, rgba(0, 0, 0, .5) 75.25%, rgba(0, 0, 0, .15) 85.25%, transparent)';

export function Book({
  children,
  className,
  duration = 1000,
  color = 'zinc',
  isStatic = false,
  size = 'md',
  radius = 'md',
  shadowSize = 'lg',
  cover,
  overlay,
  onCoverError,
}: {
  children?: ReactNode;
  className?: string;
  duration?: number;
  color?: BookColor;
  /** 静止摆位：不等悬停就保持翻开 30° 的角度 */
  isStatic?: boolean;
  size?: BookSize;
  radius?: BookRadius;
  shadowSize?: BookShadowSize;
  /** 封面图（data URL 或 asset:// URL）：给了就铺满正面，不再走渐变与 children */
  cover?: string;
  /** 压在正面最上层的自由层：铺满正面、不吃内边距，用来叠渐变与角标 */
  overlay?: ReactNode;
  /** 封面图加载失败（asset:// 失效等），调用方可据此退回渐变书名 */
  onCoverError?: () => void;
}) {
  const gradient = BOOK_COLOR_MAP[color] || BOOK_COLOR_MAP.zinc;

  return (
    <div className={cn('group z-10 w-min [--shadowColor:rgba(0,0,0,0.13)] perspective-midrange', className)}>
      <div
        style={{ width: BOOK_SIZE_MAP[size].width, transition: `transform ${duration}ms ease` }}
        className={cn(
          'relative aspect-3/4 transform-3d',
          isStatic
            ? 'transform-[rotateY(-30deg)]'
            : 'transform-[rotateY(0deg)] group-hover:transform-[rotateY(-30deg)]',
          BOOK_RADIUS_MAP[radius],
        )}
      >
        <div
          className={cn(
            'absolute inset-y-0 left-0 flex size-full flex-col justify-end overflow-hidden',
            gradient.text,
            cover ? '' : cn('bg-linear-to-tr', BOOK_SIZE_MAP[size].padding, gradient.from, gradient.to),
            BOOK_RADIUS_MAP[radius],
          )}
          style={{ transform: 'translateZ(25px)', boxShadow: '5px 5px 20px var(--shadowColor)' }}
        >
          {cover && (
            <img
              src={cover}
              alt=""
              draggable={false}
              className="size-full object-cover"
              onError={onCoverError}
            />
          )}
          <div
            className="absolute top-0 left-0 h-full"
            style={{ minWidth: '8.2%', background: SPINE_SHEEN, opacity: '0.2' }}
          />
          {!cover && <div className="pl-1">{children}</div>}
          {overlay && <div className="absolute inset-0">{overlay}</div>}
        </div>

        <div
          className="absolute left-0 bg-white"
          style={{
            top: '3px',
            bottom: '3px',
            width: '48px',
            transform: `translateX(${BOOK_SIZE_MAP[size].spineTranslation}) rotateY(90deg)`,
            background: 'linear-gradient(90deg, rgba(255,255,255,1) 50%, rgba(249,249,249,1) 50%)',
          }}
        />

        <div
          className={cn(
            'absolute inset-y-0 left-0 flex size-full flex-col justify-end overflow-hidden bg-linear-to-tr text-white',
            BOOK_SIZE_MAP[size].padding,
            gradient.from,
            gradient.to,
            BOOK_RADIUS_MAP[radius],
          )}
          style={{ transform: 'translateZ(-25px)', boxShadow: BOOK_SHADOW_SIZE_MAP[shadowSize] }}
        />
      </div>
    </div>
  );
}

export function BookHeader({ children, className }: { children?: ReactNode; className?: string }) {
  return <div className={cn('flex flex-wrap gap-2', className)}>{children}</div>;
}

export function BookTitle({ children, className }: { children?: ReactNode; className?: string }) {
  return <h1 className={cn('mt-3 mb-1 font-bold text-balance select-none', className)}>{children}</h1>;
}

export function BookDescription({ children, className }: { children?: ReactNode; className?: string }) {
  return <p className={cn('text-xs/relaxed select-none', className)}>{children}</p>;
}
