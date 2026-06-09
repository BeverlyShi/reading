/**
 * MockBookPage — 中栏书页（B-1 mock，不接 epubjs）
 * 读书页：静态 mock 章节正文；空项目：空白占位 + 开场引导位（AC8）。
 * B-2 替换为真实阅读器 / 真实项目书页。
 */

import { Sparkles } from 'lucide-react';
import { useWorkspaceLayout, useCurrentMockBook } from '@/stores/workspaceMockStore';

export function MockBookPage() {
  const { mode } = useWorkspaceLayout();
  const book = useCurrentMockBook();

  if (mode === 'blank') {
    return (
      <div className="h-full overflow-auto flex items-center justify-center p-10">
        <div className="max-w-[360px] text-center text-muted-foreground">
          <div className="mx-auto mb-4 w-12 h-12 rounded-full bg-amber-50 flex items-center justify-center">
            <Sparkles className="h-5 w-5 text-amber-500" />
          </div>
          <div className="text-sm font-semibold text-foreground mb-1.5">空项目 · 先发散再接地</div>
          <p className="text-[12.5px] leading-relaxed">
            还没有内容。左侧先和 AI 发散出想法节点，再点画布右上「导入内容」给研究接地。
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="h-full overflow-auto flex justify-center px-8 py-9">
      <div className="w-full max-w-[540px]">
        <div className="text-center font-serif text-3xl font-extrabold mb-3 text-foreground">1</div>
        <h2 className="text-center font-serif text-2xl font-extrabold leading-snug mb-6 text-foreground">
          Are You Stuck on the<br />Stress-Success Cycle?
        </h2>
        <p className="font-serif text-base leading-loose text-foreground/85 mb-4 text-justify italic">
          Girl, Maybelline, you lied to me. This mascara ain't waterproof.
        </p>
        <p className="font-serif text-base leading-loose text-foreground/85 mb-4 text-justify">
          By the time I reached the hospital, I had pulled myself together. But the{' '}
          <span className="bg-indigo-100 border-b-2 border-indigo-400 rounded-sm px-0.5">electronic screens</span>{' '}
          that had kept me wired until 1 a.m. the night before were still doing their quiet work on my brain. The
          suprachiasmatic nucleus—the brain's master clock—had been told, falsely, that it was still daytime.
        </p>
        <p className="font-serif text-base leading-loose text-foreground/85 mb-4 text-justify">
          Blue light tricks this master clock through specialized retinal receptors called ipRGCs, most sensitive to
          wavelengths around 480 nanometers. Once activated, the clock suppresses the pineal gland's production of
          melatonin—the very hormone that should be making you sleepy.
        </p>
        <p className="mt-8 text-center text-[11px] text-muted-foreground/60">
          （示意正文 · 当前书《{book?.title ?? ''}》— B-2 接入真实阅读器）
        </p>
      </div>
    </div>
  );
}
