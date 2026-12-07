/**
 * 界面侧的 ApiClient 单例（过渡期，见 docs/architecture/backend-api.md §9）。
 *
 * 界面里的服务代码一律经 getApi().call('领域.动作', …) 读写后端数据，不再自己发 SQL。
 * 现在背后是 createInProcessApi：各领域的进程内 handler 在这里汇总（任务 16 的各批往 HANDLERS 里加自己的领域），
 * 参数校验、调用方权限、错误收口与将来走 MessagePort 的客户端一致。
 * 任务 6 的服务进程就绪后，只把这里换成 MessagePort 版 ApiClient，调用方不动。
 */
import { ChangeBus, createInProcessApi, type ApiClient } from '@reading/core/api';
import { createSettingsHandlers } from './settingsHandlers';
import { applyChangeMessage, type LocalChangeMessage } from '@/stores/entityCache';

let bus: ChangeBus | null = null;
let client: ApiClient | null = null;

export function getApi(): ApiClient {
  if (!client) {
    bus = new ChangeBus(`ui-inprocess-${Date.now().toString(36)}`);
    // 变更推送进界面的实体缓存（窄订阅 hook 的数据源，见 src/stores/entityCache）。换 MessagePort 版时照样接这一行
    bus.subscribe(msg => applyChangeMessage(msg as unknown as LocalChangeMessage));
    client = createInProcessApi(
      {
        ...createSettingsHandlers(bus),
      },
      bus,
      'ui',
    );
  }
  return client;
}

/** 仅测试用：换成桩（null = 下次 getApi 重新建真的） */
export function __setApiForTests(next: ApiClient | null): void {
  client = next;
  bus = null;
}
