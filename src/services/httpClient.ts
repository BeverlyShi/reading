import { platformFetch } from '@/platform';
import { isDesktop } from './env';

export function appFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  return isDesktop()
    ? platformFetch(input, init)
    : fetch(input, init);
}
