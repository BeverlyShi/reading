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
    'has-bookshelf':  document.body.innerText.includes('我的书架') ? 'true' : 'false', // i18n-exception: 匹配界面上的中文文字
    'has-import-btn': document.body.innerText.includes('导入书籍') ? 'true' : 'false', // i18n-exception: 匹配界面上的中文文字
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
    if (!el) throw new Error(`click: not found "${sel}"`);
    el.click();
  },
  wait: (ms: number) => new Promise<void>(r => setTimeout(r, ms)),
};

// ── 测试场景 ────────────────────────────────────────────
const scenarios = [
  {
    id: 'bookshelf-loads',
    description: 'Bookshelf loads with title and import button visible',
    probe: false,
    navigate: '/',
    act: null as null | (() => Promise<void>),
  },
  {
    id: 'no-js-errors',
    description: '🔍 No JS errors on initial load',
    probe: true,
    navigate: '/',
    act: null as null | (() => Promise<void>),
  },
];

// ── 不变式 ──────────────────────────────────────────────
const invariants = [
  {
    id: 'has-content',
    description: 'Page has content, not blank',
    onlyScenarios: null as string[] | null,
    check: (s: Record<string, string>) =>
      s['has-content'] === 'true' || 'Page content is empty',
  },
  {
    id: 'bookshelf-visible',
    description: 'Bookshelf title is visible',
    onlyScenarios: ['bookshelf-loads'],
    check: (s: Record<string, string>) =>
      s['has-bookshelf'] === 'true' || 'Bookshelf title not found',
  },
  {
    id: 'import-btn-visible',
    description: 'Import button is visible',
    onlyScenarios: ['bookshelf-loads'],
    check: (s: Record<string, string>) =>
      s['has-import-btn'] === 'true' || 'Import button not found',
  },
  {
    id: 'no-js-errors',
    description: 'No unhandled JavaScript errors',
    onlyScenarios: ['no-js-errors'],
    check: (s: Record<string, string>) =>
      s['js-errors'] === '0' || `Found ${s['js-errors']} JS errors`,
  },
];

// ── window.__verify 入口（AI 调用，无需修改）────────────
(window as any).__verify = {
  version: '1.0',
  manifest: () =>
    scenarios.map(s => ({ id: s.id, description: s.description, probe: s.probe })),
  async run(scenarioId: string) {
    const s = scenarios.find(x => x.id === scenarioId);
    if (!s) return { verdict: 'BLOCKED', reason: 'Scenario not found' };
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
console.log('[AutoTest] window.__verify ready v1.0, scenarios:', scenarios.length);
