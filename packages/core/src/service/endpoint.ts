/**
 * 传输端点：协议两端只认这个小接口，具体是 DOM MessagePort、Node 的 worker_threads MessagePort、
 * Electron 的 MessagePortMain 还是测试里的内存管道，由各自的适配器包一层。
 */
export interface Endpoint {
  post(message: unknown): void;
  /** 收消息；返回取消监听 */
  onMessage(handler: (message: unknown) => void): () => void;
  /** 对端关掉（进程退出、端口被关）时回调；传输不支持就不调 */
  onClose?(handler: () => void): () => void;
  close(): void;
}

/** 有 addEventListener('message') 的端口：浏览器 / Electron 渲染进程的 MessagePort，Node worker_threads 的 MessagePort */
interface EventPortLike {
  postMessage(message: unknown): void;
  addEventListener(type: 'message', listener: (e: { data: unknown }) => void): void;
  removeEventListener(type: 'message', listener: (e: { data: unknown }) => void): void;
  addEventListener(type: 'close', listener: () => void): void;
  removeEventListener(type: 'close', listener: () => void): void;
  start?(): void;
  close(): void;
}

export function fromMessagePort(port: EventPortLike): Endpoint {
  return {
    post: (m) => port.postMessage(m),
    onMessage(handler) {
      const l = (e: { data: unknown }) => handler(e.data);
      port.addEventListener('message', l);
      port.start?.();
      return () => port.removeEventListener('message', l);
    },
    onClose(handler) {
      port.addEventListener('close', handler);
      return () => port.removeEventListener('close', handler);
    },
    close: () => port.close(),
  };
}

/** 事件发射器风格的端口（Electron 的 MessagePortMain：主进程、utilityProcess 里拿到的那种） */
export interface EmitterPortLike {
  postMessage(message: unknown): void;
  on(event: 'message', listener: (e: { data: unknown }) => void): unknown;
  off(event: 'message', listener: (e: { data: unknown }) => void): unknown;
  on(event: 'close', listener: () => void): unknown;
  off(event: 'close', listener: () => void): unknown;
  start(): void;
  close(): void;
}

export function fromEmitterPort(port: EmitterPortLike): Endpoint {
  return {
    post: (m) => port.postMessage(m),
    onMessage(handler) {
      const l = (e: { data: unknown }) => handler(e.data);
      port.on('message', l);
      port.start();
      return () => port.off('message', l);
    },
    onClose(handler) {
      port.on('close', handler);
      return () => port.off('close', handler);
    },
    close: () => port.close(),
  };
}

/** 测试用：一对直连的内存端点（异步投递，模拟真端口的时序；消息过一遍结构化克隆） */
export function memoryEndpointPair(): [Endpoint, Endpoint] {
  type Side = { handlers: Set<(m: unknown) => void>; closeHandlers: Set<() => void>; closed: boolean };
  const a: Side = { handlers: new Set(), closeHandlers: new Set(), closed: false };
  const b: Side = { handlers: new Set(), closeHandlers: new Set(), closed: false };
  const make = (self: Side, peer: Side): Endpoint => ({
    post(m) {
      if (self.closed || peer.closed) return;
      const copy = structuredClone(m);
      // 关闭前发出的消息照样送到（关闭本身也排在后面）
      queueMicrotask(() => {
        for (const h of [...peer.handlers]) h(copy);
      });
    },
    onMessage(h) {
      self.handlers.add(h);
      return () => self.handlers.delete(h);
    },
    onClose(h) {
      self.closeHandlers.add(h);
      return () => self.closeHandlers.delete(h);
    },
    close() {
      if (self.closed) return;
      self.closed = true;
      peer.closed = true;
      setTimeout(() => {
        for (const h of [...self.closeHandlers]) h();
        for (const h of [...peer.closeHandlers]) h();
      }, 0);
    },
  });
  return [make(a, b), make(b, a)];
}
