/**
 * MessagePort 版 ApiClient：契约的客户端一侧，跑在界面（预加载脚本）、主进程外壳、将来的助手进程里。
 *
 * - 握手：attach(endpoint) 后先发 hello，收到 hello-ack 前的调用先排着，握手完按序发出。
 * - 端口换了（服务重启、窗口刷新后重连）：旧端口上没回的请求一律 unavailable（调用方可重试），
 *   新端口重新握手；服务实例变了就给订阅者补一条 resync(all)，界面整体重拉。
 * - 变更 seq 跳号（丢了批次）同样补一条 resync(all)，再把这批交给订阅者。
 * - 取消：signal 一 abort 就发 cancel，本地立即以 cancelled 拒绝。
 * - 流式操作：服务推来的 chunk 交给这次调用的 onChunk。
 * - 反向调用：服务发来的 request（ui.*）交给 serveUi 注册的处理函数。
 */
import type { ApiClient, CallOptions } from '../api/client.js';
import type { ChangeMessage, Resync } from '../api/changes.js';
import { ApiError, type ApiErrorShape, type HelloAck, type Origin } from '../api/protocol.js';
import type { ArgsOf, ResultOf, ServiceOpName, ServiceOps, UiOpName } from '../api/registry.js';
import { API_VERSION } from '../api/version.js';
import type { Endpoint } from './endpoint.js';

export type UiHandlers = Partial<Record<UiOpName, (args: unknown) => Promise<unknown>>>;

export interface PortApiClient extends ApiClient {
  /** 当前连接的握手结果（还没连上 / 正在重连时等下一次握手） */
  ready(): Promise<HelloAck>;
  /** 契约之外的过渡期扩展操作（`x.*`），不做客户端校验 */
  request(op: string, args: unknown, opts?: CallOptions): Promise<unknown>;
  /** 接上（或换上）一个端点 */
  attach(endpoint: Endpoint): void;
  /** 注册反向调用的处理函数（界面才有） */
  serveUi(handlers: UiHandlers): void;
  close(): void;
}

export interface PortClientOptions {
  origin: Origin;
  /** 默认编译时的 API_VERSION；测试里可以换 */
  apiVersion?: string;
  /** 等握手的上限：超过就以 unavailable 拒绝排着的调用（服务起不来时调用方别永远挂着） */
  connectTimeoutMs?: number;
  /**
   * call() 发出前的参数校验（一般传契约的 validateArgs，早点报错）。服务端总会再校验一遍，所以可以不传：
   * 预加载脚本就不传，免得把整份 schema 打进每个窗口都要加载的脚本里。
   */
  validate?: (op: string, args: unknown) => void;
}

interface Pending {
  resolve(v: unknown): void;
  reject(e: Error): void;
  cleanup(): void;
  /** 流式操作的片 */
  onChunk?: (chunk: unknown) => void;
}

interface Conn {
  endpoint: Endpoint;
  ack: Promise<HelloAck>;
  settleAck: { resolve(a: HelloAck): void; reject(e: Error): void };
  acked: boolean;
  dead: boolean;
  pending: Map<number, Pending>;
  off: Array<() => void>;
}

export function createPortApiClient(opts: PortClientOptions): PortApiClient {
  const apiVersion = opts.apiVersion ?? API_VERSION;
  const connectTimeoutMs = opts.connectTimeoutMs ?? 15_000;
  const subscribers = new Set<(m: ChangeMessage) => void>();
  let uiHandlers: UiHandlers = {};
  let conn: Conn | null = null;
  /** 还没有任何端点时，ready() 等这一个 */
  let waiters: Array<{ resolve(c: Conn): void; reject(e: Error): void }> = [];
  let nextId = 1;
  let lastInstance: string | null = null;
  let lastSeq: number | null = null;
  let closed = false;

  const emit = (m: ChangeMessage) => {
    for (const h of [...subscribers]) {
      try {
        h(m);
      } catch (e) {
        console.error('[api] change handler failed', e);
      }
    }
  };
  const syntheticResync = (instance: string, seq: number, reason: string): Resync => ({
    type: 'resync',
    seq,
    instance,
    scope: 'all',
    reason,
    at: Date.now(),
  });

  function drop(c: Conn, reason: string) {
    if (c.dead) return;
    c.dead = true;
    for (const off of c.off) off();
    const err = new ApiError('unavailable', reason);
    if (!c.acked) c.settleAck.reject(err);
    for (const p of c.pending.values()) {
      p.cleanup();
      p.reject(err);
    }
    c.pending.clear();
    try {
      c.endpoint.close();
    } catch {
      // 已经关了
    }
    if (conn === c) conn = null;
  }

  function onMessage(c: Conn, raw: unknown) {
    if (c.dead || !raw || typeof raw !== 'object') return;
    const m = raw as { type?: string; [k: string]: unknown };
    switch (m.type) {
      case 'hello-ack': {
        const ack = m as unknown as HelloAck;
        c.acked = true;
        const restarted = lastInstance !== null && lastInstance !== ack.instance;
        lastInstance = ack.instance;
        lastSeq = ack.seq;
        c.settleAck.resolve(ack);
        if (restarted) emit(syntheticResync(ack.instance, ack.seq, '服务重启'));
        return;
      }
      case 'changes':
      case 'resync': {
        const msg = m as unknown as ChangeMessage;
        if (msg.instance !== lastInstance || (lastSeq !== null && msg.seq !== lastSeq + 1)) {
          emit(syntheticResync(msg.instance, msg.seq, '变更序号不连续'));
        }
        lastInstance = msg.instance;
        lastSeq = msg.seq;
        emit(msg);
        return;
      }
      case 'reply': {
        if (m.id === 0 && !m.ok) {
          // 握手被拒（版本不兼容）
          const err = ApiError.from(m.error as ApiErrorShape);
          if (!c.acked) c.settleAck.reject(err);
          drop(c, err.message);
          return;
        }
        const p = typeof m.id === 'number' ? c.pending.get(m.id) : undefined;
        if (!p) return;
        c.pending.delete(m.id as number);
        p.cleanup();
        if (m.ok) p.resolve(m.result);
        else p.reject(ApiError.from(m.error as ApiErrorShape));
        return;
      }
      case 'chunk': {
        const p = typeof m.id === 'number' ? c.pending.get(m.id) : undefined;
        try {
          p?.onChunk?.(m.data);
        } catch (e) {
          console.error('[api] chunk handler failed', e);
        }
        return;
      }
      case 'request': {
        const id = m.id as number;
        const op = String(m.op);
        const h = uiHandlers[op as UiOpName];
        const reply = (body: { ok: true; result: unknown } | { ok: false; error: ApiErrorShape }) => {
          if (!c.dead) c.endpoint.post({ type: 'reply', id, ...body });
        };
        if (!h) {
          reply({ ok: false, error: new ApiError('unavailable', `${op} 在这个客户端不可用`).toShape() });
          return;
        }
        h(m.args).then(
          (result) => reply({ ok: true, result: result === undefined ? null : result }),
          (e) =>
            reply({
              ok: false,
              error: (e instanceof ApiError ? e : new ApiError('internal', e instanceof Error ? e.message : String(e))).toShape(),
            }),
        );
        return;
      }
    }
  }

  function currentConn(): Promise<Conn> {
    if (closed) return Promise.reject(new ApiError('unavailable', '客户端已关闭'));
    if (conn) return Promise.resolve(conn);
    return new Promise((resolve, reject) => {
      const w = {
        resolve: (c: Conn) => {
          clearTimeout(timer);
          resolve(c);
        },
        reject: (e: Error) => {
          clearTimeout(timer);
          reject(e);
        },
      };
      const timer = setTimeout(() => {
        waiters = waiters.filter((x) => x !== w);
        reject(new ApiError('unavailable', '连不上知识库服务'));
      }, connectTimeoutMs);
      waiters.push(w);
    });
  }

  async function send(op: string, args: unknown, callOpts?: CallOptions): Promise<unknown> {
    const signal = callOpts?.signal;
    if (signal?.aborted) throw new ApiError('cancelled', '已取消');
    const c = await currentConn();
    await withTimeout(c.ack, connectTimeoutMs, () => new ApiError('unavailable', '和知识库服务握手超时'));
    if (c.dead) throw new ApiError('unavailable', '和知识库服务的连接断了');
    if (signal?.aborted) throw new ApiError('cancelled', '已取消');
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const onAbort = () => {
        if (!c.pending.has(id)) return;
        c.pending.delete(id);
        if (!c.dead) c.endpoint.post({ type: 'cancel', id });
        reject(new ApiError('cancelled', '已取消'));
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      c.pending.set(id, {
        resolve,
        reject,
        cleanup: () => signal?.removeEventListener('abort', onAbort),
        ...(callOpts?.onChunk ? { onChunk: callOpts.onChunk } : {}),
      });
      c.endpoint.post({ type: 'request', id, op, args });
    });
  }

  return {
    async call<K extends ServiceOpName>(op: K, args: ArgsOf<ServiceOps, K>, callOpts?: CallOptions) {
      opts.validate?.(op, args);
      return (await send(op, args, callOpts)) as ResultOf<ServiceOps, K>;
    },
    request: send,
    onChange(h) {
      subscribers.add(h);
      return () => subscribers.delete(h);
    },
    async ready() {
      const c = await currentConn();
      return c.ack;
    },
    serveUi(handlers) {
      uiHandlers = { ...uiHandlers, ...handlers };
    },
    attach(endpoint) {
      if (closed) {
        endpoint.close();
        return;
      }
      if (conn) drop(conn, '和知识库服务的连接已更换');
      let settleAck!: Conn['settleAck'];
      const ack = new Promise<HelloAck>((resolve, reject) => {
        settleAck = { resolve, reject };
      });
      // 没人等的时候被拒也别冒成未处理的 rejection
      ack.catch(() => {});
      const c: Conn = { endpoint, ack, settleAck, acked: false, dead: false, pending: new Map(), off: [] };
      c.off.push(endpoint.onMessage((m) => onMessage(c, m)));
      const offClose = endpoint.onClose?.(() => drop(c, '知识库服务断开了'));
      if (offClose) c.off.push(offClose);
      conn = c;
      endpoint.post({ type: 'hello', apiVersion, client: opts.origin });
      const ws = waiters;
      waiters = [];
      for (const w of ws) w.resolve(c);
    },
    close() {
      closed = true;
      if (conn) drop(conn, '客户端已关闭');
      for (const w of waiters) w.reject(new ApiError('unavailable', '客户端已关闭'));
      waiters = [];
    },
  };
}

function withTimeout<T>(p: Promise<T>, ms: number, err: () => Error): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(err()), ms);
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e) => {
        clearTimeout(t);
        reject(e);
      },
    );
  });
}
