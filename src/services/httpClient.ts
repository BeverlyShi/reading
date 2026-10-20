import { platformFetch } from '@/platform';
import { isTauri } from './env';

export function appFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  return isTauri()
    ? platformFetch(input, init)
    : fetch(input, init);
}
