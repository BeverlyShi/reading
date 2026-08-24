/**
 * CardRefHoverTip.tsx — 引用文字的悬停浮条（卡片引用与关联卡 · 批 4）
 *
 * 指针在一处引用上停 300ms，文字上方浮出 `[目标卡标题] 打开 取消关联`：看是谁、要不要打开、
 * 要不要拆掉这条引用，三件事都在这里，选区工具条那边只剩「关联卡片」（选文字=建，悬停=看/拆）。
 *
 * 同 SlashMenu / 选区工具条：portal 到 body、按屏幕坐标 fixed 定位，不跟着画布 transform 一起缩。
 * 根上的 `data-card-ref-tip` 是给两处「点外面就收」的监听放行用的——点浮条上的按钮既不该让卡片
 * 退出编辑态，也不该把弹出卡关掉。
 */
import { createPortal } from 'react-dom';

/** 此刻浮条要显示的那一处引用（由卡片按悬停的 span 算出来） */
export interface CardRefTipState {
  targetCardId: string;
  title: string;
  /** 引用文字的屏幕坐标（浮条自己往上抬一行） */
  left: number;
  top: number;
}

export function CardRefHoverTip({ tip, onOpen, onUnlink, onEnter, onLeave }: {
  tip: CardRefTipState | null;
  onOpen: () => void;
  onUnlink: () => void;
  /** 指针移进浮条：不收（否则从文字挪到按钮的路上浮条就没了） */
  onEnter: () => void;
  onLeave: () => void;
}) {
  if (!tip) return null;
  return createPortal(
    <div
      className="card-ref-tip"
      data-card-ref-tip
      style={{ left: tip.left, top: tip.top }}
      onPointerEnter={onEnter}
      onPointerLeave={onLeave}
      // 静止态下手上可能还留着一段选区，按下去别让它没了
      onMouseDown={e => e.preventDefault()}
    >
      <span className="card-ref-tip-title" title={tip.title || '未命名卡片'}>
        {tip.title || '未命名卡片'}
      </span>
      <button type="button" className="card-ref-tip-btn" onClick={onOpen}>打开</button>
      <button type="button" className="card-ref-tip-btn card-ref-tip-unlink" onClick={onUnlink}>
        取消关联
      </button>
    </div>,
    document.body,
  );
}
