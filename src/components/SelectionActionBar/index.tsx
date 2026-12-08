/**
 * SelectionActionBar
 *
 * 用户选中文本后弹出的毛玻璃操作条，提供「引用」「高亮」「笔记」「翻译」「摘录」「复制」入口
 * （「引用」只在给了 onCite 时出现，恒排第一：把选中的原文作为引用块落进总结；
 * 「高亮」「笔记」只在能画高亮的阅读器里给（文章、EPUB），这时不给「摘录」——高亮本身就写进摘录页；
 * 「复制」只在给了 onCopy 时出现：收件箱条目这类没有真 bookId 的场景不该有这两样；
 * 「AI 伴读」只在给了 onAskAi 时出现，恒排最后：把选中的这段带进助手输入框，见 services/aiCompanion）。
 * 遵循两步触发设计：操作条本身不发起任何 AI 请求，由用户主动点击触发。
 *
 * 定位逻辑复用 calcPosition()，与 TranslationBubble 共享同一套坐标系。
 *
 * 注意：入场动画 keyframe 必须与 calcPosition() 的 showBelow 判断保持一致，
 * 不能在 keyframe 中硬编码 translateY(-100%)，否则 showBelow=true 时位置错误。
 *
 * 开合由 open 驱动（不要在外面 `open && <SelectionActionBar/>`）：关时保持挂载 100ms 只淡出，
 * 位置停在关之前那一处，期间不接点击；退场途中又选了一段，直接在新位置重新进场。
 */

import { Fragment, useState, type ReactNode } from 'react';
import { Copy, Highlighter, Languages, LoaderCircle, MessageSquare, Quote, TextQuote } from '@/components/ui/icons';
import { useTranslation } from 'react-i18next';
import { ABOVE_GAP, BELOW_GAP, TOP_MARGIN } from '@/lib/bubblePosition';
import { AiCompanionIcon } from '@/components/agent/AiCompanionIcon';
import { KEEP_AGENT_OPEN } from '@/services/aiCompanion';
import { MOTION, prefersReducedMotion, usePresence } from '@/lib/motion';

interface BarAction {
  key: string;
  label: string;
  icon: ReactNode;
  onClick: () => void;
  disabled: boolean;
  /** 标签加粗（引用） */
  strong?: boolean;
  /** 按钮上额外的属性（AI 伴读的 KEEP_AGENT_OPEN） */
  extra?: Record<string, unknown>;
}

/** 一格的宽度；格与格之间一条 1px 分隔线 */
const ACTION_BTN_W = 56;
const ACTION_BAR_H = 36;
/** 提示胶囊的估算宽度，只用来决定它挂在操作条左边还是右边（挤到容器外就换边）。 */
const HINT_W = 168;

interface SelectionActionBarProps {
  /** 选区稳定、该露出来时为 true；默认 true（测试里直接渲染） */
  open?: boolean;
  x: number;
  y: number;
  yBottom: number;
  containerWidth: number;
  containerHeight?: number; // 保留以便未来扩展，当前仅用 containerWidth 做水平钳位
  isTranslating?: boolean;
  onTranslate: () => void;
  /** 摘录（不在页面上留色）：画不了高亮的阅读器（PDF、收件箱、转写稿）用；不给就不渲染这一格 */
  onSave?: () => void;
  /** 高亮（同时写进摘录页，见 useReaderHighlights）；给了排在引用后面 */
  onHighlight?: () => void;
  /** 高亮并写笔记 */
  onNote?: () => void;
  /** 复制原文（剪贴板带上出处，见 lib/readerCopy）；不给就不渲染这一格 */
  onCopy?: () => void;
  /** 引用（见 SelectionOverlay）；不给就不渲染这一格。给了恒排第一 */
  onCite?: () => void;
  /** 「AI 伴读」；不给（不在桌面 app 里）就不渲染这一格。给了恒排最后 */
  onAskAi?: () => void;
  /** 操作条旁边的一句灰字提示（收件箱用它说明「摘录后自动收录到未归类」）；不给就不显示。 */
  hint?: string;
}

/** 退场时停留的位置：关之后外面的选区坐标可能已清掉，淡出要停在原处 */
interface BarPlace { x: number; y: number; yBottom: number; containerWidth: number }

export function SelectionActionBar({ open = true, ...props }: SelectionActionBarProps) {
  const { mounted, state } = usePresence(open, MOTION.exitMicro);
  const { x, y, yBottom, containerWidth } = props;
  const [kept, setKept] = useState<BarPlace>({ x, y, yBottom, containerWidth });
  if (open && (kept.x !== x || kept.y !== y || kept.yBottom !== yBottom || kept.containerWidth !== containerWidth)) {
    setKept({ x, y, yBottom, containerWidth });
  }
  if (!mounted) return null;
  return <BarBody {...props} {...(open ? null : kept)} closing={state === 'closed'} />;
}

function BarBody({
  x, y, yBottom,
  containerWidth,
  closing,
  isTranslating = false,
  onTranslate,
  onSave,
  onHighlight,
  onNote,
  onCopy,
  onCite,
  onAskAi,
  hint,
}: Omit<SelectionActionBarProps, 'open'> & { closing: boolean }) {
  const { t } = useTranslation('reader');
  // 排序：引用恒第一、AI 伴读恒最后；高亮 / 笔记是最常用的，紧跟在引用后面
  const candidates: (BarAction | false | undefined)[] = [
    onCite && { key: 'cite', label: t('actionBar.cite'), icon: <TextQuote size={14} />, onClick: onCite, disabled: isTranslating, strong: true },
    onHighlight && { key: 'highlight', label: t('actionBar.highlight'), icon: <Highlighter size={14} />, onClick: onHighlight, disabled: isTranslating },
    onNote && { key: 'note', label: t('actionBar.note'), icon: <MessageSquare size={14} />, onClick: onNote, disabled: isTranslating },
    {
      key: 'translate', label: t('actionBar.translate'), onClick: onTranslate, disabled: false,
      icon: isTranslating ? <LoaderCircle size={14} style={{ animation: 'spin 1s linear infinite' }} /> : <Languages size={14} />,
    },
    onSave && { key: 'excerpt', label: t('actionBar.excerpt'), icon: <Quote size={14} />, onClick: onSave, disabled: isTranslating },
    // 复制：EPUB 在桌面 app 里 Cmd+C 走不通（沙箱 iframe 不派事件），靠它兜底
    onCopy && { key: 'copy', label: t('actionBar.copy'), icon: <Copy size={14} />, onClick: onCopy, disabled: isTranslating },
    onAskAi && { key: 'ask', label: t('actionBar.ask'), icon: <AiCompanionIcon size={14} />, onClick: onAskAi, disabled: isTranslating, extra: KEEP_AGENT_OPEN },
  ];
  const actions = candidates.filter((a): a is BarAction => !!a);
  const count = actions.length;
  // 只有翻译 / 摘录两格时沿用原来的 128 宽（收件箱条目），多格按 56 一格排
  const barWidth = count === 2 ? 128 : count * ACTION_BTN_W + (count - 1);
  const btnWidth = (barWidth - (count - 1)) / count;
  // 操作条只有 36px 高，不复用 calcPosition（其 showBelow 阈值按大型气泡设计，会过早切换到下方）。
  // 只要上方有 ACTION_BAR_H + ABOVE_GAP + TOP_MARGIN = 56px 的空间，就优先显示在选区上方。
  const spaceAbove = y - ABOVE_GAP - TOP_MARGIN;
  const showBelow  = spaceAbove < ACTION_BAR_H + ABOVE_GAP;   // ~48px，极少触发

  const clampedX = Math.max(
    barWidth / 2 + 8,
    Math.min(x, containerWidth - barWidth / 2 - 8),
  );
  const topPx   = showBelow ? yBottom + BELOW_GAP : y - ABOVE_GAP;
  const transform = showBelow ? 'translateX(-50%)' : 'translateX(-50%) translateY(-100%)';

  // 向上显示时：从略低处淡入；向下显示时：从略高处淡入
  // 退场只淡（定位本身占着 transform，不叠位移），时长取 --motion-exit-micro（减少动态效果时也是 100ms 纯淡）
  // 减少动态效果：进场也不带 4px 位移，只淡
  const animation = closing
    ? 'motion-fade-out var(--motion-exit-micro) var(--ease-in) forwards'
    : prefersReducedMotion() ? 'motion-fade-in var(--motion-micro) var(--ease-out)'
    : `${showBelow ? 'actionBarInBelow' : 'actionBarInAbove'} 150ms ease-out forwards`;

  const glassStyle: React.CSSProperties = {
    position: 'absolute',
    left: clampedX,
    top: topPx,
    transform,
    width: barWidth,
    height: ACTION_BAR_H,
    display: 'flex',
    alignItems: 'center',
    borderRadius: 10,
    overflow: 'hidden',
    backdropFilter: 'blur(12px) saturate(180%)',
    WebkitBackdropFilter: 'blur(12px) saturate(180%)',
    background: 'rgba(255,255,255,0.72)',
    border: '1px solid rgba(255,255,255,0.45)',
    boxShadow: '0 4px 24px rgba(0,0,0,0.12), 0 1px 4px rgba(0,0,0,0.08)',
    zIndex: 30,
    animation,
    // 一关就不再接点击（淡出那 100ms 里点到的应该是底下的正文）
    pointerEvents: closing ? 'none' : undefined,
  };

  const btnStyle = (disabled: boolean): React.CSSProperties => ({
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 2,
    width: btnWidth,
    height: '100%',
    border: 'none',
    background: 'transparent',
    cursor: disabled ? 'default' : 'pointer',
    opacity: disabled ? 0.4 : 1,
    pointerEvents: disabled || closing ? 'none' : 'auto',
    color: 'rgba(30,30,30,0.85)',
    transition: 'background 120ms ease',
    flexShrink: 0,
  });

  const labelStyle: React.CSSProperties = {
    fontSize: 12,
    fontWeight: 400,
    lineHeight: 1,
    letterSpacing: 0.2,
    whiteSpace: 'nowrap',
  };

  // 提示挂在操作条右侧，右边放不下就换到左侧；上下与操作条同高居中对齐。
  const hintOnRight = clampedX + barWidth / 2 + 8 + HINT_W <= containerWidth;
  const hintStyle: React.CSSProperties = {
    position: 'absolute',
    left: hintOnRight
      ? clampedX + barWidth / 2 + 8
      : clampedX - barWidth / 2 - 8 - HINT_W,
    top: topPx,
    transform: showBelow ? undefined : 'translateY(-100%)',
    width: HINT_W,
    height: ACTION_BAR_H,
    display: 'flex',
    alignItems: 'center',
    justifyContent: hintOnRight ? 'flex-start' : 'flex-end',
    zIndex: 30,
    pointerEvents: 'none',
    animation: closing ? 'motion-fade-out var(--motion-exit-micro) var(--ease-in) forwards' : undefined,
  };

  const dividerStyle: React.CSSProperties = {
    width: 1,
    height: 20,
    background: 'rgba(0,0,0,0.08)',
    flexShrink: 0,
  };

  return (
    <>
      {/* keyframe 注入：两套，分别对应显示在选区上方和下方的情况 */}
      <style>{`
        @keyframes actionBarInAbove {
          from { opacity: 0; transform: translateX(-50%) translateY(calc(-100% + 4px)); }
          to   { opacity: 1; transform: translateX(-50%) translateY(-100%); }
        }
        @keyframes actionBarInBelow {
          from { opacity: 0; transform: translateX(-50%) translateY(-4px); }
          to   { opacity: 1; transform: translateX(-50%); }
        }
      `}</style>

      <div
        style={glassStyle}
        onMouseDown={e => {
          // 阻止冒泡：防止根 div 的 onMouseDown 触发 closeBubble
          // 阻止默认：防止点击按钮时清除 iframe 内的文字选区
          e.stopPropagation();
          e.preventDefault();
        }}
      >
        {actions.map((action, i) => (
          <Fragment key={action.key}>
            {i > 0 && <div style={dividerStyle} />}
            <button
              {...action.extra}
              style={btnStyle(action.disabled)}
              onClick={action.onClick}
              onMouseEnter={e => {
                if (!action.disabled) (e.currentTarget as HTMLElement).style.background = 'rgba(0,0,0,0.05)';
              }}
              onMouseLeave={e => {
                (e.currentTarget as HTMLElement).style.background = 'transparent';
              }}
              title={action.label}
            >
              {action.icon}
              <span style={action.strong ? { ...labelStyle, fontWeight: 600 } : labelStyle}>{action.label}</span>
            </button>
          </Fragment>
        ))}
      </div>

      {hint && (
        <div style={hintStyle}>
          <span className="rounded-full bg-muted px-2.5 py-1 text-meta leading-none
 text-muted-foreground">
            {hint}
          </span>
        </div>
      )}
    </>
  );
}
