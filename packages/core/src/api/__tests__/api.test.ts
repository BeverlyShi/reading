/**
 * 接口契约的自检：操作表结构、schema 能用、JSON 往返、版本规则、进程内适配器与变更总线的行为。
 */
import { describe, expect, it } from 'vitest';
import { Value } from 'typebox/value';

import {
  API_VERSION,
  ApiError,
  Change,
  ChangeBus,
  PageMeta,
  SERVICE_OPS,
  UI_OPS,
  createInProcessApi,
  isApiCompatible,
  settingSchema,
  validateArgs,
  type ChangeMessage,
  type OpSpec,
} from '../index.js';

const ops = SERVICE_OPS as Record<string, OpSpec>;

const samplePage = {
  rel: '机器学习/笔记.md',
  type: 'output',
  title: '笔记',
  status: '未解答',
  topic: '机器学习',
  createdAt: null,
  mtimeMs: 1,
  hash: 'ab',
  version: 3,
  summary: '',
  bookId: null,
  bookIds: [],
  referenceBooks: {},
  mergedFrom: [],
  outLinks: [],
  danglingLinks: [],
  linkNames: [],
  parseWarnings: [],
  noResearchNote: false,
  review: 'clean',
  editedBy: { user: true, ai: false },
};

describe('操作表', () => {
  it('名字都是「领域.动作」，服务与反向两张表不重名', () => {
    for (const name of [...Object.keys(ops), ...Object.keys(UI_OPS)]) {
      expect(name).toMatch(/^[a-z]+\.[a-zA-Z]+$/);
    }
    for (const name of Object.keys(UI_OPS)) expect(ops[name]).toBeUndefined();
  });

  it('每个操作都有说明、参数是对象 schema、调用方非空', () => {
    for (const [name, spec] of Object.entries(ops)) {
      expect(spec.summary, name).not.toBe('');
      expect((spec.args as { type?: string }).type, name).toBe('object');
      expect(spec.callers.length, name).toBeGreaterThan(0);
    }
  });

  it('原子、长任务、会产生变更的只能是命令', () => {
    for (const [name, spec] of Object.entries(ops)) {
      if (spec.atomic || spec.job || spec.emits) expect(spec.kind, name).toBe('command');
    }
  });

  it('外部客户端（mcp / relay）只能调查询与 tools.*，不能直接调写命令', () => {
    for (const [name, spec] of Object.entries(ops)) {
      if (spec.kind === 'command' && !name.startsWith('tools.')) {
        expect(spec.callers, name).not.toContain('mcp');
        expect(spec.callers, name).not.toContain('relay');
      }
    }
  });
});

describe('形状', () => {
  it('PageMeta 校验通过且能 JSON 往返', () => {
    expect(Value.Check(PageMeta, samplePage)).toBe(true);
    expect(JSON.parse(JSON.stringify(samplePage))).toEqual(samplePage);
  });

  it('变更的几种形状', () => {
    expect(Value.Check(Change, { entity: 'page', op: 'upsert', key: samplePage.rel, data: samplePage })).toBe(true);
    expect(Value.Check(Change, { entity: 'page', op: 'move', from: 'a.md', key: samplePage.rel, data: samplePage })).toBe(true);
    expect(Value.Check(Change, { entity: 'page', op: 'remove', key: 'a.md' })).toBe(true);
    expect(Value.Check(Change, { entity: 'progress', op: 'upsert', key: 'b1', data: { bookId: 'b1', progressPercent: 30, currentChapter: null, lastReadAt: null, position: null } })).toBe(true);
    // upsert 必须带元数据
    expect(Value.Check(Change, { entity: 'page', op: 'upsert', key: 'a.md' })).toBe(false);
    expect(Value.Check(Change, { entity: 'nope', op: 'upsert', key: 'x' })).toBe(false);
  });
});

describe('参数校验', () => {
  it('合格的参数放行，不合格的报 invalid_args，未知操作报 unknown_op', () => {
    expect(() => validateArgs('pages.get', { rel: 'a.md' })).not.toThrow();
    expect(() => validateArgs('pages.get', { rel: 1 })).toThrow(expect.objectContaining({ code: 'invalid_args' }));
    expect(() => validateArgs('pages.write', { rel: 'a.md', content: 'x' })).toThrow(ApiError);
    expect(() => validateArgs('pages.write', { rel: 'a.md', content: 'x', baseHash: null })).not.toThrow();
    expect(() => validateArgs('nope.op', {})).toThrow(expect.objectContaining({ code: 'unknown_op' }));
  });

  it('设置按登记表校验键与值', () => {
    expect(settingSchema('ui_language')).not.toBeNull();
    expect(settingSchema('transcript_pos:book-1')).not.toBeNull();
    expect(settingSchema('transcript_pos:')).toBeNull();
    expect(settingSchema('whatever')).toBeNull();
    expect(() => validateArgs('settings.set', { key: 'ui_language', value: 'en' })).not.toThrow();
    expect(() => validateArgs('settings.set', { key: 'ui_language', value: 'fr' })).toThrow(expect.objectContaining({ code: 'invalid_args' }));
    expect(() => validateArgs('settings.get', { key: 'whatever' })).toThrow(expect.objectContaining({ code: 'invalid_args' }));
    expect(() => validateArgs('settings.getMany', { keys: ['ui_language', 'whatever'] })).toThrow(ApiError);
  });
});

describe('版本', () => {
  it('major 相同且服务 minor 不低于客户端才兼容', () => {
    expect(isApiCompatible(API_VERSION, API_VERSION)).toBe(true);
    expect(isApiCompatible('1.2.0', '1.1.5')).toBe(true);
    expect(isApiCompatible('1.1.0', '1.2.0')).toBe(false);
    expect(isApiCompatible('2.0.0', '1.0.0')).toBe(false);
    expect(isApiCompatible('x', '1.0.0')).toBe(false);
  });
});

describe('进程内适配器与变更总线', () => {
  it('调到处理函数、带上发起方；没实现的回 unavailable；角色不许的回 forbidden', async () => {
    const bus = new ChangeBus('t');
    const seen: ChangeMessage[] = [];
    const api = createInProcessApi(
      {
        'pages.get': async ({ rel }) => ({ ...samplePage, rel }) as never,
        'pages.markReviewed': async ({ rel }, ctx) => {
          bus.publish(ctx.origin, ctx.requestId, [{ entity: 'page', op: 'upsert', key: rel, data: samplePage as never }]);
          return null;
        },
      },
      bus,
      'ui',
    );
    api.onChange((m) => seen.push(m));

    expect((await api.call('pages.get', { rel: 'x.md' }))?.rel).toBe('x.md');
    await api.call('pages.markReviewed', { rel: 'x.md' });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ type: 'changes', seq: 1, origin: 'ui', instance: 't' });

    await expect(api.call('pages.read', { rel: 'x.md' })).rejects.toMatchObject({ code: 'unavailable' });

    const mcp = createInProcessApi({}, bus, 'mcp');
    await expect(mcp.call('pages.write', { rel: 'a.md', content: '', baseHash: null })).rejects.toMatchObject({ code: 'forbidden' });
  });

  it('处理函数抛普通错误收成 internal', async () => {
    const api = createInProcessApi({ 'pages.get': async () => { throw new Error('boom'); } }, new ChangeBus('t'), 'ui');
    await expect(api.call('pages.get', { rel: 'a.md' })).rejects.toMatchObject({ code: 'internal', message: 'boom' });
  });

  it('seq 连续递增，resync 也占号；空批次不发', () => {
    const bus = new ChangeBus('t');
    const seqs: number[] = [];
    bus.subscribe((m) => seqs.push(m.seq));
    bus.publish('watcher', null, []);
    bus.publish('watcher', null, [{ entity: 'page', op: 'remove', key: 'a.md' }]);
    bus.resync('wiki', 'test');
    expect(seqs).toEqual([1, 2]);
    expect(bus.currentSeq).toBe(2);
  });
});
