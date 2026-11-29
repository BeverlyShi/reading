/**
 * feed/remoteEbook.ts — 把订阅里「整本」条目（外刊一期）的电子书文件下到本地缓存。
 *
 * 下载在主进程做（download_remote_ebook，见 packages/desktop/src/remoteEbook.ts）：落
 * <数据目录>/ebooks/<网址哈希>.<epub|pdf>，同一网址只下一次。点开阅读与收录共用这一份文件。
 * 同一网址正在下的那一趟在这里合并：点开后紧接着点收录，不会并发下两次。
 */
import { invoke } from '@/platform';
import { isTauri } from '../env';

const inflight = new Map<string, Promise<string>>();

export function downloadRemoteEbook(url: string): Promise<string> {
  if (!isTauri()) return Promise.reject(new Error('Only available in the desktop app'));
  const running = inflight.get(url);
  if (running) return running;
  const task = invoke<string>('download_remote_ebook', { url }).finally(() => inflight.delete(url));
  inflight.set(url, task);
  return task;
}
