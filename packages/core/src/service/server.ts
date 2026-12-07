/**
 * 协议的服务端：一个服务实例接待多条连接（界面每个窗口一条、主进程外壳一条、将来助手 / MCP 各一条）。
 *
 * 每条连接：
 *   - 先握手：版本按 isApiCompatible 判；不兼容回 id = 0 的 version_mismatch 错误后断开。
 *   - 发起方（origin）在 connect 时由撮合方（主进程）定，不信消息里的自报。
 *   - 请求：契约操作做角色 + 参数校验后交给处理函数；没实现的回 unavailable。处理函数抛的异常一律收成 ApiError。
 *   - 取消：按请求 id 触发 AbortSignal，处理函数尽力而为。
 *   - 流式操作（OpSpec.chunk）：处理函数经 ctx.emit 推 chunk，最后照常回 reply。
 *   - 握手后订阅变更总线，批次原样推给客户端（seq 由总线统一编号）。
 *   - 反向调用：服务经 callUi 请求「界面」连接做只有界面能做的事（ops/ui.ts）。
 *
 * 过渡期扩展操作（extensions）：契约之外、名字以 `x.` 开头的操作，给还没收进契约的老通道用
 * （界面裸 SQL、少数纯数据命令）。不进契约、不做 schema 校验，只按 callers 放行；任务 16 去裸 SQL 后删掉。
 */
import { assertCaller, toApiError, validateArgs, type ChangeBus, type HandlerContext, type PartialHandlers } from '../api/client.js';
import type { ChangeMessage } from '../api/changes.js';
import { ApiError, type HelloAck, type Origin } from '../api/protocol.js';
import { isStreamOp, isUiOp } from '../api/registry.js';
import { API_VERSION, isApiCompatible } from '../api/version.js';
import type { Endpoint } from './endpoint.js';

export interface ExtensionOp {
  callers: readonly Origin[];
  handler(args: unknown, ctx: HandlerContext): Promise<unknown>;
}
export type ExtensionOps = Record<string, ExtensionOp>;

/** 每次调用结束报一声（诊断日志记慢调用、错误、写入流水用） */
export interface CallRecord {
  op: string;
  origin: Origin;
  /** 从服务收到请求到回执发出 */
  ms: number;
  error?: string;
  /**
   * callScope 给的：在仓储队列里等了多久、仓储执行了多久（多条语句累加）。
   * 不含「进门前」的等待：服务事件循环被一段同步活占着时请求在端口里等，那段由事件循环延迟探针记（node/probe.ts）
   */
  queueMs?: number;
  dbMs?: number;
  /** 原样的参数：接收方只许挑路径这类元信息记，不许把参数整个落盘（会带正文） */
  args?: unknown;
}

/** 一次调用的上下文（服务进程用 AsyncLocalStorage 实现，见 node/callContext.ts） */
export interface CallScope {
  run<T>(fn: () => Promise<T>): Promise<T>;
  measures(): { queueMs: number; dbMs: number };
}

export interface ServiceServerOptions {
  handlers: PartialHandlers;
  bus: ChangeBus;
  extensions?: ExtensionOps;
  /** 默认编译时的 API_VERSION；测试里可以换 */
  apiVersion?: string;
  /** 服务未就绪时契约操作回 unavailable（system.info 例外，用来查就绪状态） */
  isReady?: () => boolean;
  onCall?: (record: CallRecord) => void;
  /** 每个请求开一个上下文（排队分级与计时用）；不给就直接跑 */
  callScope?: (op: string, origin: Origin) => CallScope;
}

interface Pending {
  resolve(v: unknown): void;
  reject(e: Error): void;
  timer: ReturnType<typeof setTimeout>;
}

export class ServerConnection {
  private handshaken = false;
  private closed = false;
  private unsubscribe: (() => void) | null = null;
  private readonly inflight = new Map<number, AbortController>();
  private readonly outgoing = new Map<number, Pending>();
  private nextOutId = 1;
  private readonly offMessage: () => void;
  private readonly offClose: (() => void) | undefined;

  constructor(
    private readonly server: ServiceServer,
    private readonly endpoint: Endpoint,
    readonly origin: Origin,
  ) {
    this.offMessage = endpoint.onMessage((m) => this.receive(m));
    this.offClose = endpoint.onClose?.(() => this.close());
  }

  get ready(): boolean {
    return this.handshaken && !this.closed;
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.unsubscribe?.();
    this.offMessage();
    this.offClose?.();
    for (const c of this.inflight.values()) c.abort();
    this.inflight.clear();
    for (const p of this.outgoing.values()) {
      clearTimeout(p.timer);
      p.reject(new ApiError('unavailable', '连接已断开'));
    }
    this.outgoing.clear();
    try {
      this.endpoint.close();
    } catch {
      // 端口可能已经被对端关了
    }
    this.server.forget(this);
  }

  /** 服务 → 这条连接的反向请求 */
  request(op: string, args: unknown, timeoutMs: number): Promise<unknown> {
    if (!this.ready) return Promise.reject(new ApiError('unavailable', '连接未就绪'));
    const id = this.nextOutId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.outgoing.delete(id);
        reject(new ApiError('timeout', `${op} 超时`));
      }, timeoutMs);
      this.outgoing.set(id, { resolve, reject, timer });
      this.endpoint.post({ type: 'request', id, op, args });
    });
  }

  private post(m: unknown): void {
    if (!this.closed) this.endpoint.post(m);
  }

  private receive(raw: unknown): void {
    if (this.closed || !raw || typeof raw !== 'object') return;
    const m = raw as { type?: string; [k: string]: unknown };
    switch (m.type) {
      case 'hello':
        return this.hello(String(m.apiVersion ?? ''));
      case 'request':
        if (typeof m.id !== 'number' || typeof m.op !== 'string') return;
        if (!this.handshaken) {
          return this.post({ type: 'reply', id: m.id, ok: false, error: new ApiError('unavailable', '还没握手').toShape() });
        }
        void this.dispatch(m.id, m.op, m.args);
        return;
      case 'cancel':
        if (typeof m.id === 'number') this.inflight.get(m.id)?.abort();
        return;
      case 'reply': {
        const p = typeof m.id === 'number' ? this.outgoing.get(m.id) : undefined;
        if (!p) return;
        this.outgoing.delete(m.id as number);
        clearTimeout(p.timer);
        if (m.ok) p.resolve(m.result);
        else p.reject(ApiError.from(m.error as never));
        return;
      }
    }
  }

  private hello(clientVersion: string): void {
    const serverVersion = this.server.apiVersion;
    if (!isApiCompatible(serverVersion, clientVersion)) {
      this.post({
        type: 'reply',
        id: 0,
        ok: false,
        error: new ApiError('version_mismatch', `服务契约 ${serverVersion} 不能接待按 ${clientVersion} 编译的客户端`, {
          server: serverVersion,
          client: clientVersion,
        }).toShape(),
      });
      // 留一点时间让拒绝的回执先送到，再断开
      setTimeout(() => this.close(), 50);
      return;
    }
    if (this.handshaken) return;
    this.handshaken = true;
    const bus = this.server.bus;
    const ack: HelloAck = { type: 'hello-ack', apiVersion: serverVersion, seq: bus.currentSeq, instance: bus.instance };
    this.post(ack);
    // 回执和订阅之间没有 await：回执里的 seq 之后的批次一条不落
    this.unsubscribe = bus.subscribe((msg: ChangeMessage) => this.post(msg));
  }

  private async dispatch(id: number, op: string, args: unknown): Promise<void> {
    const started = Date.now();
    const scope = this.server.options.callScope?.(op, this.origin);
    const ctrl = new AbortController();
    this.inflight.set(id, ctrl);
    const ctx: HandlerContext = { origin: this.origin, requestId: id, signal: ctrl.signal };
    // 流式操作：处理函数每 emit 一片就推给客户端（同请求 id，在最终 reply 之前）；取消后不再推
    if (isStreamOp(op)) ctx.emit = (data) => !ctrl.signal.aborted && this.post({ type: 'chunk', id, data });
    let error: string | undefined;
    try {
      const result = scope ? await scope.run(() => this.server.run(op, args, ctx)) : await this.server.run(op, args, ctx);
      if (ctrl.signal.aborted) throw new ApiError('cancelled', '已取消');
      this.post({ type: 'reply', id, ok: true, result: result === undefined ? null : result });
    } catch (e) {
      const err = ctrl.signal.aborted && !(e instanceof ApiError) ? new ApiError('cancelled', '已取消') : toApiError(e);
      error = err.code;
      this.post({ type: 'reply', id, ok: false, error: err.toShape() });
    } finally {
      this.inflight.delete(id);
      this.server.options.onCall?.({
        op,
        origin: this.origin,
        ms: Date.now() - started,
        args,
        ...(error ? { error } : {}),
        ...(scope ? scope.measures() : {}),
      });
    }
  }
}

export class ServiceServer {
  private readonly connections = new Set<ServerConnection>();

  constructor(readonly options: ServiceServerOptions) {}

  get bus(): ChangeBus {
    return this.options.bus;
  }

  get apiVersion(): string {
    return this.options.apiVersion ?? API_VERSION;
  }

  /** 接一条新连接；origin 由撮合方定 */
  connect(endpoint: Endpoint, origin: Origin): ServerConnection {
    const c = new ServerConnection(this, endpoint, origin);
    this.connections.add(c);
    return c;
  }

  /** @internal 连接关闭时自己摘掉 */
  forget(c: ServerConnection): void {
    this.connections.delete(c);
  }

  get connectionCount(): number {
    return this.connections.size;
  }

  closeAll(): void {
    for (const c of [...this.connections]) c.close();
  }

  /** 执行一个操作（连接收到请求时调；服务内部也可以直接用，origin 取 ctx 里的） */
  async run(op: string, args: unknown, ctx: HandlerContext): Promise<unknown> {
    const ext = this.options.extensions && Object.hasOwn(this.options.extensions, op) ? this.options.extensions[op] : undefined;
    if (ext) {
      if (!ext.callers.includes(ctx.origin)) throw new ApiError('forbidden', `${ctx.origin} 不能调 ${op}`);
      return ext.handler(args, ctx);
    }
    assertCaller(op, ctx.origin);
    validateArgs(op, args);
    if (op !== 'system.info' && this.options.isReady && !this.options.isReady()) {
      throw new ApiError('unavailable', '服务还在启动');
    }
    const handler = (this.options.handlers as Record<string, ((a: unknown, c: HandlerContext) => Promise<unknown>) | undefined>)[op];
    if (!handler) throw new ApiError('unavailable', `${op} 还没有实现`);
    return handler(args, ctx);
  }

  /**
   * 反向调用界面：找一条握手完的界面连接（最近连上的优先，通常是前台窗口），问它。
   * 界面没开回 unavailable。
   */
  async callUi(op: string, args: unknown, timeoutMs = 10_000): Promise<unknown> {
    if (!isUiOp(op)) throw new ApiError('unknown_op', `未知的界面操作：${op}`);
    const ui = [...this.connections].reverse().find((c) => c.origin === 'ui' && c.ready);
    if (!ui) throw new ApiError('unavailable', '界面没有打开');
    return ui.request(op, args, timeoutMs);
  }
}
