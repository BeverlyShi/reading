/** local/no-raw-sql：界面不许新增裸 SQL */
import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { describe, it } from 'vitest';
import rule from '../no-raw-sql.js';

RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.itOnly = it.only;

const tester = new RuleTester({
  languageOptions: { parser: tseslint.parser, parserOptions: { ecmaFeatures: { jsx: true } } },
});

tester.run('no-raw-sql', rule, {
  valid: [
    `import { api } from '@/services/api'; await api.call('books.list', {});`,
    `const db = useStore(s => s.db); db.select();`,
    `window.wenji.app.version();`,
    `invoke('read_file', { path });`,
    `const { app } = window.wenji;`,
  ],
  invalid: [
    { code: `import { getDb } from '@/services/db';`, errors: [{ messageId: 'raw' }] },
    { code: `import { getDb as open } from './db';`, errors: [{ messageId: 'raw' }] },
    { code: `import { executeBatchAtomic } from '../db';`, errors: [{ messageId: 'raw' }] },
    { code: `const db = await (await import('./db')).getDb();`, errors: [{ messageId: 'raw' }] },
    { code: `const db = await dbModule.getDb();`, errors: [{ messageId: 'raw' }] },
    { code: `await openDatabase('sqlite:x.db');`, errors: [{ messageId: 'raw' }] },
    { code: `await invoke('db_execute_batch', { statements });`, errors: [{ messageId: 'raw' }] },
    { code: `await window.wenji.db.select('SELECT 1');`, errors: [{ messageId: 'raw' }] },
    { code: `await window.wenji?.db.execute('DELETE FROM books');`, errors: [{ messageId: 'raw' }] },
    { code: `await (window as any).wenji.db.select('SELECT 1');`, errors: [{ messageId: 'raw' }] },
    { code: `const { db } = window.wenji;`, errors: [{ messageId: 'raw' }] },
    { code: `await wenji['db'].select('SELECT 1');`, errors: [{ messageId: 'raw' }] },
  ],
});
