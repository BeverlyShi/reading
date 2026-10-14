import type { OAuthHelpers } from '@cloudflare/workers-oauth-provider';
import type { DeviceRelay } from './deviceRelay';
import type { Pairing } from './pairing';

interface RelayEnv {
  OAUTH_KV: KVNamespace;
  DEVICE_RELAY: DurableObjectNamespace<DeviceRelay>;
  PAIRING: DurableObjectNamespace<Pairing>;
  /** 对外地址（不带尾斜杠），OAuth resource = `${PUBLIC_URL}/mcp` */
  PUBLIC_URL: string;
  /** OAuthProvider 注入给 defaultHandler 的帮手 */
  OAUTH_PROVIDER: OAuthHelpers;
}

export type Env = RelayEnv;

/** completeAuthorization 写进 token 的 props */
export interface AuthProps {
  deviceId: string;
}

declare global {
  namespace Cloudflare {
    interface Env extends RelayEnv {}
  }
}
