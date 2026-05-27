// 由 AutoTest Agent 自动生成 — src/verify/index.ts
// 作用：让 AI 可以结构化地验证这款深度阅读 App 的前端行为
// 添加场景：编辑下方 scenarios 数组
// 添加规则：编辑下方 invariants 数组

// ── 错误监听（页面加载即生效）────────────────────────────
(window as any).__autotest_errors = [];
window.addEventListener('error', e => (window as any).__autotest_errors.push(e.message));
window.addEventListener('unhandledrejection', e =>
  (window as any).__autotest_errors.push(String(e.reason))
);

// ── 状态读取 ────────────────────────────────────────────
function readState(): Record<string, string> {
  const unit = document.querySelector('[data-state-unit]');
  const result: Record<string, string> = {
    'has-content':    document.body.innerText.trim().length > 0 ? 'true' : 'false',
    'has-bookshelf':  document.body.innerText.includes('我的书架') ? 'true' : 'false',
    'has-import-btn': document.body.innerText.includes('导入书籍') ? 'true' : 'false',
    'js-errors':      String((window as any).__autotest_errors?.length ?? 0),
    'url':            location.pathname,
  };
  if (unit) {
    for (const attr of Array.from(unit.attributes)) {
      if (attr.name.startsWith('data-state-')) {
        result[attr.name.replace('data-state-', '')] = attr.value;
      }
    }
  }
  return result;
}

const driver = {
  click: (sel: string) => {
    const el = document.querySelector<HTMLElement>(sel);
    if (!el) throw new Error(`click: 找不到 "${sel}"`);
    el.click();
  },
  wait: (ms: number) => new Promise<void>(r => setTimeout(r, ms)),
};

// ── 测试场景 ────────────────────────────────────────────
const scenarios = [
  {
    id: 'bookshelf-loads',
    description: '书架页面正常加载，标题与导入按钮可见',
    probe: false,
    navigate: '/',
    act: null as null | (() => Promise<void>),
  },
  {
    id: 'no-js-errors',
    description: '🔍 初始加载无 JS 报错',
    probe: true,
    navigate: '/',
    act: null as null | (() => Promise<void>),
  },
];

// ── 不变式 ──────────────────────────────────────────────
const invariants = [
  {
    id: 'has-content',
    description: '页面有实际内容，不是空白',
    onlyScenarios: null as string[] | null,
    check: (s: Record<string, string>) =>
      s['has-content'] === 'true' || '页面内容为空',
  },
  {
    id: 'bookshelf-visible',
    description: '书架标题"我的书架"可见',
    onlyScenarios: ['bookshelf-loads'],
    check: (s: Record<string, string>) =>
      s['has-bookshelf'] === 'true' || '未找到"我的书架"标题',
  },
  {
    id: 'import-btn-visible',
    description: '"导入书籍"按钮可见',
    onlyScenarios: ['bookshelf-loads'],
    check: (s: Record<string, string>) =>
      s['has-import-btn'] === 'true' || '未找到"导入书籍"按钮',
  },
  {
    id: 'no-js-errors',
    description: '无 JavaScript 未处理报错',
    onlyScenarios: ['no-js-errors'],
    check: (s: Record<string, string>) =>
      s['js-errors'] === '0' || `发现 ${s['js-errors']} 个 JS 报错`,
  },
];

// ── window.__verify 入口（AI 调用，无需修改）────────────
(window as any).__verify = {
  version: '1.0',
  manifest: () =>
    scenarios.map(s => ({ id: s.id, description: s.description, probe: s.probe })),
  async run(scenarioId: string) {
    const s = scenarios.find(x => x.id === scenarioId);
    if (!s) return { verdict: 'BLOCKED', reason: '场景不存在' };
    await driver.wait(200);
    if (s.act) { await s.act(); await driver.wait(100); }
    const state = readState();
    const checks = invariants
      .filter(inv => !inv.onlyScenarios || inv.onlyScenarios.includes(scenarioId))
      .map(inv => {
        const r = inv.check(state);
        return { rule: inv.description, status: r === true ? 'ok' : 'fail', detail: r === true ? null : r };
      });
    return {
      scenarioId,
      verdict: checks.some(c => c.status === 'fail') ? 'FAIL' : 'PASS',
      checks,
      state,
    };
  },
  async runAll() {
    const out = [];
    for (const s of scenarios) out.push(await this.run(s.id));
    return out;
  },
};
console.log('[AutoTest] window.__verify 就绪 v1.0，场景数:', scenarios.length);
