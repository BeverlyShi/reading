/**
 * local/no-layout-transition — 动画只许动 transform / opacity（2026-12 架构改造任务 8）。
 *
 * 对宽、高、位置（width / height / min-/max- / left / top / right / bottom / inset）做过渡或动画，
 * 每一帧都要重新排版：文件树开合用 transition-[width] 时，3000 个节点的树每帧重排，整列开合有 60–100ms 的长任务。
 * 要开合、滑动，用 transform（translate / scale）配合一次性改尺寸（FLIP），见 TopicTreeColumn。
 *
 * 拦三种写法：
 * 1. Tailwind 任意值过渡类：transition-[width]、transition-[left,right,width] 等（字符串、模板字符串里都查）；
 * 2. 行内样式：style={{ transition: 'width 200ms' }}、transitionProperty: 'height'；
 * 3. Motion 的动画目标：animate / initial / exit / while* 里出现 width、height、left、top 等键。
 * transition-all 不拦（按钮、开关常用，通常只有颜色在变）；真要动尺寸的 transition-all 同样该改。
 */
const LAYOUT_PROPS = new Set([
  'width', 'height', 'min-width', 'max-width', 'min-height', 'max-height',
  'left', 'top', 'right', 'bottom', 'inset',
  // 2026-12 动效补齐：这几样同样每帧重排 / 重绘，不走合成层
  'margin', 'padding', 'grid-template-rows', 'grid-template-columns', 'clip-path',
]);
const MOTION_KEYS = new Set(['width', 'height', 'minWidth', 'maxWidth', 'minHeight', 'maxHeight', 'left', 'top', 'right', 'bottom', 'inset', 'margin', 'padding', 'gridTemplateRows', 'gridTemplateColumns', 'clipPath']);
const MOTION_PROPS = new Set(['animate', 'initial', 'exit', 'whileHover', 'whileTap', 'whileFocus', 'whileDrag', 'whileInView']);

const kebab = name => name.replace(/[A-Z]/g, ch => `-${ch.toLowerCase()}`);

/** Tailwind 的 transition-[a,b] 里点名的属性 */
function tailwindHits(text) {
  const hits = [];
  for (const match of text.matchAll(/transition-\[([^\]]+)\]/g)) {
    for (const prop of match[1].split(',')) {
      const name = prop.trim();
      if (LAYOUT_PROPS.has(name)) hits.push(name);
    }
  }
  return hits;
}

/** CSS transition / transition-property 值里点名的属性：每段第一个词 */
function cssHits(value) {
  return value.split(',').map(part => part.trim().split(/\s+/)[0]).map(kebab).filter(name => LAYOUT_PROPS.has(name));
}

const keyName = prop => (prop.type === 'Property' && !prop.computed
  ? (prop.key.type === 'Identifier' ? prop.key.name : prop.key.type === 'Literal' ? String(prop.key.value) : null)
  : null);

export default {
  meta: {
    type: 'problem',
    docs: { description: '动画只动 transform / opacity：禁止对宽高、位置做过渡或动画' },
    schema: [],
    messages: {
      tailwind: '不要对 {{props}} 做过渡（每帧重排）：改用 transform / opacity，尺寸一次改到位再用 FLIP 补过渡（见 eslint-rules/no-layout-transition.js）',
      style: '行内 transition 动了 {{props}}（每帧重排）：改用 transform / opacity',
      motion: 'Motion 动画目标里有 {{props}}（每帧重排）：改用 x / y / scale / opacity',
    },
  },
  create(context) {
    const checkText = (node, text) => {
      const hits = tailwindHits(text);
      if (hits.length) context.report({ node, messageId: 'tailwind', data: { props: hits.join(', ') } });
    };
    const stringOf = node => {
      if (node.type === 'Literal' && typeof node.value === 'string') return node.value;
      if (node.type === 'TemplateLiteral') return node.quasis.map(q => q.value.cooked ?? '').join(' ');
      return null;
    };
    return {
      Literal(node) {
        if (typeof node.value === 'string') checkText(node, node.value);
      },
      TemplateElement(node) {
        checkText(node, node.value.cooked ?? node.value.raw);
      },
      Property(node) {
        const name = keyName(node);
        if (name !== 'transition' && name !== 'transitionProperty') return;
        const text = stringOf(node.value);
        if (text === null) return;
        const hits = cssHits(text);
        if (hits.length) context.report({ node, messageId: 'style', data: { props: hits.join(', ') } });
      },
      JSXAttribute(node) {
        if (node.name.type !== 'JSXIdentifier' || !MOTION_PROPS.has(node.name.name)) return;
        const expr = node.value?.type === 'JSXExpressionContainer' ? node.value.expression : null;
        if (!expr || expr.type !== 'ObjectExpression') return;
        const hits = expr.properties.map(keyName).filter(name => name && MOTION_KEYS.has(name));
        if (hits.length) context.report({ node, messageId: 'motion', data: { props: hits.join(', ') } });
      },
    };
  },
};
