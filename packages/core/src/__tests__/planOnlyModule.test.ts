/**
 * isPlanOnlyModule：只引用自带学习组件（@/components/plan）、不自己调 app 的模块，app 直接放行权限。
 */

import { describe, expect, it } from 'vitest';

import { isPlanOnlyModule } from '../wikiModuleSpec.js';

const STANDARD = `import { PlanOverview } from "@/components/plan"

export default function Overview() {
  return <PlanOverview />
}`;

describe('isPlanOnlyModule', () => {
  it('标准写法：只 import @/components/plan，可再有 react', () => {
    expect(isPlanOnlyModule('react', STANDARD)).toBe(true);
    expect(isPlanOnlyModule('react', `import * as React from 'react'
import { UnitGoals, UnitDeliverable } from '@/components/plan'

export default function Unit() {
  return <div className="absolute top-0 flex flex-col"><UnitGoals unit="u1" /><UnitDeliverable /></div>
}`)).toBe(true);
  });

  it('源码里自己调 app：callApp、readingModule、useTopicData、@/lib/reading-app 都不算', () => {
    const withCall = `import { callApp } from "@/lib/reading-app"
${STANDARD}`;
    expect(isPlanOnlyModule('react', withCall)).toBe(false);
    expect(isPlanOnlyModule('react', `${STANDARD}\nconst go = () => callApp('data.write', {})`)).toBe(false);
    expect(isPlanOnlyModule('react', `${STANDARD}\nconst go = () => window.readingModule.call('assistant.run', {})`)).toBe(false);
    expect(isPlanOnlyModule('react', `${STANDARD}\nconst x = useTopicData`)).toBe(false);
    // 绕开 readingModule 直接发消息、拿全局对象、动态 import 也不算
    expect(isPlanOnlyModule('react', `${STANDARD}\nparent.postMessage({}, '*')`)).toBe(false);
    expect(isPlanOnlyModule('react', `${STANDARD}\nconst w = globalThis`)).toBe(false);
    expect(isPlanOnlyModule('react', `${STANDARD}\nconst m = import("@/lib/reading-app")`)).toBe(false);
  });

  it('import 了别的包，或根本没 import 学习组件，都不算', () => {
    expect(isPlanOnlyModule('react', `import { Button } from "@/components/ui/button"\n${STANDARD}`)).toBe(false);
    expect(isPlanOnlyModule('react', `import { cn } from "@/lib/utils"\n${STANDARD}`)).toBe(false);
    expect(isPlanOnlyModule('react', `export { PlanOverview as default } from "@/components/ui/card"\n${STANDARD}`)).toBe(false);
    expect(isPlanOnlyModule('react', `import * as React from "react"\nexport default function A() { return <p>hi</p> }`)).toBe(false);
    // 认不出的 import 写法（关键字个数对不上）宁可不算
    expect(isPlanOnlyModule('react', `${STANDARD}\n// import x`)).toBe(false);
  });

  it('空源码、HTML 模块、不是字符串都不算', () => {
    expect(isPlanOnlyModule('react', '')).toBe(false);
    expect(isPlanOnlyModule('react', '   \n')).toBe(false);
    expect(isPlanOnlyModule('react', undefined)).toBe(false);
    expect(isPlanOnlyModule('html', STANDARD)).toBe(false);
  });
});
