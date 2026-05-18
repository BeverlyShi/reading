import { fetch as tauriFetch } from '@tauri-apps/plugin-http';
import { isTauri } from './env';

export function appFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  return isTauri()
    ? tauriFetch(input, init)
    : fetch(input, init);
}
