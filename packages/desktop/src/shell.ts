/**
 * shell.ts — 主进程里还没搬进服务的后台活（照片导入、清点、删除，字幕回写，下音频，文字版取数，中转读语言）访问数据的口子。
 *
 * 主进程拿不到任意 SQL（架构 v2 任务 B5 删了 x.sql / x.cmd）：能用契约的走 serviceClient().call（settings.get、books.get、
 * books.savePages），其余每件事一个服务内部操作 `x.shell.*`（语句写死在 core/service/node/shellOps.ts），经主进程自己那条
 * origin = service 的连接发过去。
 */
import { serviceClient } from './serviceHost';

/** 调一个 x.shell.* 内部操作 */
export function shellOp<T = unknown>(op: `x.shell.${string}`, args: Record<string, unknown> = {}): Promise<T> {
  return serviceClient().request(op, args) as Promise<T>;
}

/** 契约里的操作（主进程是 service 角色） */
export function serviceApi() {
  return serviceClient();
}
