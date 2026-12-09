/** local/no-layout-transition：动画只许动 transform / opacity */
import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { describe, it } from 'vitest';
import rule from '../no-layout-transition.js';

RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.itOnly = it.only;

const tester = new RuleTester({
  languageOptions: { parser: tseslint.parser, parserOptions: { ecmaFeatures: { jsx: true } } },
});

tester.run('no-layout-transition', rule, {
  valid: [
    `const a = 'transition-[background-color,opacity] duration-150';`,
    `const a = 'transition-colors transition-all transition-transform';`,
    `const el = <div style={{ transition: 'transform 200ms, opacity 200ms' }} />;`,
    `const el = <motion.div animate={{ opacity: 1, x: 0, scale: 1 }} />;`,
    `const el = <div className="w-0 h-7 top-1/2" />;`,
  ],
  invalid: [
    { code: `const a = 'flex transition-[width] duration-200';`, errors: [{ messageId: 'tailwind' }] },
    { code: 'const a = `x ${y} transition-[left,right,width]`;', errors: [{ messageId: 'tailwind' }] },
    { code: `const a = cn('transition-[max-height]');`, errors: [{ messageId: 'tailwind' }] },
    { code: `const el = <div style={{ transition: 'height 200ms ease' }} />;`, errors: [{ messageId: 'style' }] },
    { code: `const s = { transitionProperty: 'opacity, top' };`, errors: [{ messageId: 'style' }] },
    { code: `const el = <motion.div animate={{ height: 20, opacity: 1 }} />;`, errors: [{ messageId: 'motion' }] },
    { code: `const el = <motion.div exit={{ width: 0 }} />;`, errors: [{ messageId: 'motion' }] },
    { code: `const a = 'transition-[grid-template-rows] duration-200';`, errors: [{ messageId: 'tailwind' }] },
    { code: `const a = 'transition-[margin,opacity]';`, errors: [{ messageId: 'tailwind' }] },
    { code: `const s = { transition: 'clip-path 300ms' };`, errors: [{ messageId: 'style' }] },
  ],
});
