/**
 * Card3D — 悬停时跟着鼠标倾斜的 3D 卡片。
 *
 * 从 Inspira UI 的 Vue 组件移植（https://registry.inspira-ui.com/card-3d.json，MIT）：
 * 纯 CSS 3D + 鼠标位置换算成 rotateX/rotateY，零依赖。CardContainer 负责透视与鼠标追踪，
 * CardBody 撑起 3D 舞台（尺寸交给调用方的 className），CardItem 里的元素按 translateZ
 * 浮起来，倾斜时才有层次。
 *
 * 与 Vue 版的差别只在状态传递：provide/inject 换成 React Context，CardItem 的 transform
 * 直接由 state 算出来写进 style，不用 ref + watch。
 */

import { createContext, useContext, useRef, useState, type CSSProperties, type ElementType, type ReactNode } from 'react';
import { cn } from '@/lib/utils';

/** 鼠标是否在卡片上——CardItem 据此决定浮起还是落回 */
const MouseEnteredContext = createContext(false);

export function CardContainer({ children, className, containerClassName }: {
  children?: ReactNode;
  className?: string;
  containerClassName?: string;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [isMouseEntered, setIsMouseEntered] = useState(false);

  const handleMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!containerRef.current) return;
    const { left, top, width, height } = containerRef.current.getBoundingClientRect();
    // 除以 25：鼠标从中心走到边缘大约换来 ±5°，再大就晃得离谱了
    const x = (e.clientX - left - width / 2) / 25;
    const y = (e.clientY - top - height / 2) / 25;
    containerRef.current.style.transform = `rotateY(${x}deg) rotateX(${y}deg)`;
  };

  const handleMouseLeave = () => {
    setIsMouseEntered(false);
    if (containerRef.current) containerRef.current.style.transform = 'rotateY(0deg) rotateX(0deg)';
  };

  return (
    <div className={cn('flex items-center justify-center p-2', containerClassName)} style={{ perspective: '1000px' }}>
      <div
        ref={containerRef}
        style={{ transformStyle: 'preserve-3d' }}
        className={cn('relative flex items-center justify-center transition-all duration-200 ease-linear', className)}
        onMouseEnter={() => setIsMouseEntered(true)}
        onMouseMove={handleMouseMove}
        onMouseLeave={handleMouseLeave}
      >
        <MouseEnteredContext.Provider value={isMouseEntered}>{children}</MouseEnteredContext.Provider>
      </div>
    </div>
  );
}

export function CardBody({ children, className, style }: {
  children?: ReactNode;
  className?: string;
  style?: CSSProperties;
}) {
  return (
    <div className={className} style={{ transformStyle: 'preserve-3d', ...style }}>
      {children}
    </div>
  );
}

export function CardItem({
  as: Tag = 'div',
  children,
  className,
  style,
  translateX = 0,
  translateY = 0,
  translateZ = 0,
  rotateX = 0,
  rotateY = 0,
  rotateZ = 0,
  ...rest
}: {
  as?: ElementType;
  children?: ReactNode;
  className?: string;
  style?: CSSProperties;
  translateX?: number;
  translateY?: number;
  translateZ?: number;
  rotateX?: number;
  rotateY?: number;
  rotateZ?: number;
  [key: string]: unknown;
}) {
  const isMouseEntered = useContext(MouseEnteredContext);
  const transform = isMouseEntered
    ? `translateX(${translateX}px) translateY(${translateY}px) translateZ(${translateZ}px) rotateX(${rotateX}deg) rotateY(${rotateY}deg) rotateZ(${rotateZ}deg)`
    : 'translateX(0px) translateY(0px) translateZ(0px) rotateX(0deg) rotateY(0deg) rotateZ(0deg)';

  return (
    <Tag className={cn('w-fit transition duration-500 ease-in-out', className)} style={{ ...style, transform }} {...rest}>
      {children}
    </Tag>
  );
}
