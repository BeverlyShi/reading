/**
 * FullscreenOverlay — 通用全屏 overlay（C2-S3a BEV-125）
 *
 * 把原本散落在 ReaderPage 的「展开全屏」内联实现收敛成一个组件，供知识图谱、
 * 对话画布等右栏面板共用：占满阅读区、顶栏「返回阅读」+ 居中标题、Esc 收回、
 * 进入/退出淡入淡出。
 *
 * 父组件只需持有一个 boolean（open），收回逻辑交给 onClose；进入/退出动画与
 * Esc 监听都封装在内部（mounted 控制是否挂载，visible 控制过渡）。
 *
 * cover 决定铺满范围：
 *   - 'content'（默认）：absolute 铺满最近的定位父容器（通常是阅读内容区），
 *     顶部阅读工具栏仍可见。
 *   - 'window'：fixed 铺满整个网页视口（macOS 原生标题栏之下），连同阅读工具栏
 *     一起盖住，给画布等场景一个干净的全屏空间（BEV-179）。
 */

import { useEffect, useState } from 'react';
import { ChevronLeft } from 'lucide-react';
import { useTranslation } from 'react-i18next';

interface FullscreenOverlayProps {
  open: boolean;
  title: string;
  onClose: () => void;
  children: React.ReactNode;
  /** 铺满范围：'content' = 仅内容区（默认）；'window' = 整个网页视口 */
  cover?: 'content' | 'window';
}

const EXIT_MS = 200; // 与下方 transition-duration 对齐

export function FullscreenOverlay({ open, title, onClose, children, cover = 'content' }: FullscreenOverlayProps) {
  // mounted: 是否在 DOM 中（退出动画期间仍需保留）；visible: 过渡目标态
  const { t } = useTranslation('app');
  const [mounted, setMounted] = useState(open);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    if (open) {
      setMounted(true);
      // 下一帧再点亮，确保过渡从初始态开始
      const raf = requestAnimationFrame(() => setVisible(true));
      return () => cancelAnimationFrame(raf);
    }
    // 关闭：先淡出，动画结束再卸载
    setVisible(false);
    const t = setTimeout(() => setMounted(false), EXIT_MS);
    return () => clearTimeout(t);
  }, [open]);

  // Esc 收回（仅挂载期间监听）
  useEffect(() => {
    if (!mounted) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [mounted, onClose]);

  if (!mounted) return null;

  return (
    <div
      className={`${cover === 'window' ? 'fixed' : 'absolute'} inset-0 z-50 bg-background flex flex-col`}
      style={{
        opacity:    visible ? 1 : 0,
        transform:  visible ? 'translateY(0)' : 'translateY(10px)',
        transition: `opacity ${EXIT_MS}ms ease-out, transform ${EXIT_MS}ms ease-out`,
      }}
    >
      <div className="relative flex items-center px-4 h-10 border-b border-border/40 shrink-0">
        <button
          className="flex items-center gap-1.5 text-xs text-muted-foreground/70 hover:text-foreground transition-colors"
          onClick={onClose}
        >
          <ChevronLeft size={14} />
          <span>{t('fullscreen.backToReading')}</span>
        </button>
        <span className="absolute inset-x-0 text-center text-xs font-semibold text-foreground/70 pointer-events-none">
          {title}
        </span>
      </div>
      <div className="flex-1 min-h-0">
        {children}
      </div>
    </div>
  );
}
