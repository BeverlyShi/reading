/**
 * SlotToolbar.tsx — 槽位 hover 工具条（画布布局模板 · 批 2）
 *
 * 编辑模板区域改的是**槽位数据**不是模板代码，所以这条工具条是通用的：按槽位模型出不同的
 * 增删排序按钮（list 排队、tree 长枝、grid 只删），外加所有模型都有的「露出」三选。
 * 按钮本身不做事，把动作原样交回 LayoutRegionNode——那里才有 slotOps 与落库。
 */
import type { FlatSlot, Reveal, SlotModel } from '@/services/canvas/templateEngine';

export type SlotAction =
  | 'ins-before' | 'ins-after' | 'up' | 'down'
  | 'add-child' | 'add-sibling' | 'collapse'
  | 'reveal-full' | 'reveal-title' | 'reveal-dot'
  | 'reset-offset'
  | 'del';

const REVEAL_ACTS: Array<{ act: SlotAction; reveal: Reveal; text: string; title: string }> = [
  { act: 'reveal-full', reveal: 'full', text: '全', title: '整张卡片' },
  { act: 'reveal-title', reveal: 'title', text: '题', title: '只露标题' },
  { act: 'reveal-dot', reveal: 'dot', text: '点', title: '收成一个圆点' },
];

export function SlotToolbar({ model, slot, hasOffset, shown, onAct }: {
  model: SlotModel;
  slot: FlatSlot;
  /** 槽里的卡被拖偏过：多给一个「归位」按钮把偏移抹平 */
  hasOffset?: boolean;
  /** 槽里有卡时 hover 归卡片管（卡片是另一个 RF 节点，CSS :hover 够不着），由宿主点名显示 */
  shown?: boolean;
  onAct: (act: SlotAction) => void;
}) {
  // 工具条压在画布上：按下就别让 React Flow 拿去拖节点 / 平移画布
  const btn = (act: SlotAction, text: string, opts: { title?: string; danger?: boolean; active?: boolean } = {}) => (
    <button
      key={act}
      type="button"
      className={`nodrag nopan${opts.danger ? ' danger' : ''}${opts.active ? ' active' : ''}`}
      title={opts.title}
      onPointerDown={e => e.stopPropagation()}
      onClick={e => { e.stopPropagation(); onAct(act); }}
    >
      {text}
    </button>
  );

  return (
    <div className={`tpl-slot-bar${shown ? ' shown' : ''}`}>
      {model === 'list' && (
        <>
          {btn('ins-before', '前插')}
          {btn('ins-after', '后插')}
          {btn('up', '上移')}
          {btn('down', '下移')}
        </>
      )}
      {model === 'tree' && (
        <>
          {btn('add-child', '加子')}
          {btn('add-sibling', '加兄弟')}
          {slot.hasChildren && btn('collapse', slot.collapsed ? '展开' : '折叠')}
        </>
      )}
      <span className="tpl-slot-bar-sep" />
      {REVEAL_ACTS.map(r => btn(r.act, r.text, { title: r.title, active: slot.reveal === r.reveal }))}
      {hasOffset && btn('reset-offset', '归位', { title: '把这张卡挪回槽位原点' })}
      <span className="tpl-slot-bar-sep" />
      {btn('del', model === 'tree' && slot.hasChildren ? '删子树' : '删除', { danger: true })}
    </div>
  );
}
