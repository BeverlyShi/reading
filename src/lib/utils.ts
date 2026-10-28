import { clsx, type ClassValue } from "clsx"
import { extendTailwindMerge } from "tailwind-merge"

/**
 * App.css 里自定义的具名档位要告诉 tailwind-merge，否则 cn() 合并时
 * text-meta / text-ui 会被当成文字颜色、shadow-float 会被当成阴影颜色，和真正的颜色类互相顶掉。
 */
const twMerge = extendTailwindMerge({
  extend: {
    theme: {
      text: ["tiny", "meta", "ui"],
      leading: ["prose"],
      shadow: ["card", "raise", "float", "panel"],
    },
  },
})

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}
