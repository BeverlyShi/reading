/**
 * local/no-raw-sql — 界面不许再新增裸 SQL（2026-12 架构方案 v2 任务 A4）。
 *
 * 数据该经知识库服务的接口（`@reading/core/api` 的 `领域.动作`）读写，服务是唯一写入方。界面里还有一批文件
 * 直接拿数据库连接发 SQL，它们按 v2 第 2 批（B2–B4）整文件搬进服务，搬一个从白名单里删一个，B5 时白名单清零、
 * 本规则改成全禁。白名单在 eslint.config.js，新文件不许加进去。
 *
 * 拦这几种拿连接 / 发 SQL 的入口：
 * 1. `getDb`、`executeBatchAtomic`（src/services/db.ts）：导入、调用、`mod.getDb()` 都算；
 * 2. 平台层的 `openDatabase(...)` 与 `invoke('db_execute_batch', ...)`（getDb / executeBatchAtomic 的底层）；
 * 3. 预加载暴露的 `window.wenji.db`（`wenji.db`、`window.wenji?.db`、`const { db } = window.wenji` 都算）。
 */
const NAMES = new Set(['getDb', 'executeBatchAtomic', 'openDatabase']);

const propName = node => (node.computed
  ? (node.property.type === 'Literal' ? String(node.property.value) : null)
  : node.property.type === 'Identifier' ? node.property.name : null);

/** node 是 `wenji` 或 `xxx.wenji` */
const isWenji = node => (node.type === 'Identifier' && node.name === 'wenji')
  || (node.type === 'MemberExpression' && propName(node) === 'wenji');

/** 去掉 `a!`、`(a as X)` 这类 TS 包装 */
const unwrap = node => (node && (node.type === 'TSNonNullExpression' || node.type === 'TSAsExpression' || node.type === 'ChainExpression')
  ? unwrap(node.expression) : node);

export default {
  meta: {
    type: 'problem',
    docs: { description: '界面不许新增裸 SQL：数据读写走知识库服务接口' },
    schema: [],
    messages: {
      raw: '界面不许新增裸 SQL（{{what}}）：数据读写走知识库服务接口（@reading/core/api）。存量文件的白名单在 eslint.config.js，新文件不许加（见 eslint-rules/no-raw-sql.js）',
    },
  },
  create(context) {
    const report = (node, what) => context.report({ node, messageId: 'raw', data: { what } });
    return {
      ImportSpecifier(node) {
        const name = node.imported.type === 'Identifier' ? node.imported.name : node.imported.value;
        if (NAMES.has(name)) report(node, name);
      },
      CallExpression(node) {
        const callee = unwrap(node.callee);
        if (callee.type === 'Identifier' && NAMES.has(callee.name)) {
          report(node, callee.name);
        } else if (callee.type === 'MemberExpression' && NAMES.has(propName(callee))) {
          report(node, propName(callee));
        } else if (
          ((callee.type === 'Identifier' && callee.name === 'invoke') || (callee.type === 'MemberExpression' && propName(callee) === 'invoke'))
          && node.arguments[0]?.type === 'Literal' && node.arguments[0].value === 'db_execute_batch'
        ) {
          report(node, "invoke('db_execute_batch')");
        }
      },
      MemberExpression(node) {
        if (propName(node) === 'db' && isWenji(unwrap(node.object))) report(node, 'window.wenji.db');
      },
      VariableDeclarator(node) {
        // const { db } = window.wenji
        if (node.id.type !== 'ObjectPattern' || !node.init || !isWenji(unwrap(node.init))) return;
        for (const p of node.id.properties) {
          if (p.type === 'Property' && !p.computed && p.key.type === 'Identifier' && p.key.name === 'db') report(p, 'window.wenji.db');
        }
      },
    };
  },
};
