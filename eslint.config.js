// 最小 ESLint 安全网 —— 仅为 ConversationCanvas 拆分服务。
// 项目本无 ESLint；tsc 抓不到 useCallback/useMemo 依赖数组抄漏（陈旧闭包），
// 这是拆 hook 时唯一的静默 bug 来源，故引入 exhaustive-deps 作为拆分门禁。
// 作用域仅限被拆文件目录，避免全库历史警告干扰信号。拆分收尾后可保留或按需撤除。
import reactHooks from 'eslint-plugin-react-hooks';
import tseslint from 'typescript-eslint';

export default [
  {
    files: ['src/components/ConversationCanvas/**/*.{ts,tsx}'],
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: { ecmaFeatures: { jsx: true } },
    },
    plugins: { 'react-hooks': reactHooks },
    rules: {
      // warn（非 error）：拆分门禁只关心「新增的 missing 依赖」——那是陈旧闭包=真 bug。
      // 「unnecessary 依赖」是装饰性过度重算，不该逼着改 memo 触发时机、破坏零行为改动。
      // 每步核对：eslint 输出里不得出现新的 "missing dependency"。
      'react-hooks/exhaustive-deps': 'warn',
      'react-hooks/rules-of-hooks': 'error',
    },
  },
];
