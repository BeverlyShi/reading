/**
 * 测试用：界面 getApi() 的录音桩。导入、补抽这类流程只看「调了哪个契约操作、带了什么参数」，
 * 不起服务也不接库。用法：
 *   vi.mock('<…>/services/api', async () => (await import('<…>/libraryApiStub')).libraryApiModule());
 *   import { libraryApi } from '<…>/libraryApiStub';
 * 每个测试文件各自一份（vitest 按文件隔离模块）；beforeEach 里 libraryApi.reset()。
 */
import { vi } from 'vitest';

type Args = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

function defaults(op: string, args: Args): unknown {
  switch (op) {
    case 'books.create':
      return { id: args.book.id ?? 'new-id', relPath: null, fileHash: null, ...args.book };
    case 'books.list':
    case 'books.pages':
    case 'books.pendingText':
    case 'progress.list':
    case 'topics.legacyGroups':
      return [];
    default:
      return null;
  }
}

export function createLibraryApiStub() {
  const calls: Array<{ op: string; args: Args }> = [];
  const handlers = new Map<string, (args: Args) => unknown>();
  const call = vi.fn(async (op: string, args: Args) => {
    calls.push({ op, args });
    const handler = handlers.get(op);
    return handler ? handler(args) : defaults(op, args);
  });
  return {
    client: { call, onChange: () => () => {} },
    calls,
    /** 换掉某个操作的回答 */
    on(op: string, fn: (args: Args) => unknown) {
      handlers.set(op, fn);
    },
    reset() {
      calls.length = 0;
      handlers.clear();
      call.mockClear();
    },
    argsOf(op: string): Args | undefined {
      return calls.find(c => c.op === op)?.args;
    },
    callsOf(op: string): Args[] {
      return calls.filter(c => c.op === op).map(c => c.args);
    },
    called(op: string, pred?: (args: Args) => boolean): boolean {
      return calls.some(c => c.op === op && (!pred || pred(c.args)));
    },
  };
}

export const libraryApi = createLibraryApiStub();

/** 整个 services/api 模块的替身 */
export function libraryApiModule() {
  return {
    getApi: () => libraryApi.client,
    hasServiceApi: () => false,
    servedByService: () => false,
    __setApiForTests: () => {},
  };
}
