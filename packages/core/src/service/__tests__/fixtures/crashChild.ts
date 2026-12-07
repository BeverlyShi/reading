/**
 * 杀进程测试的子进程（crashRecovery.test.ts 用 tsx 起）：在给定的数据目录上起一个真的知识库服务，经协议调一条写入命令。
 * 环境变量 READING_TEST_INTENT_KILL_AT=k 时，意图日志第 k 次落盘后进程 SIGKILL 自己（见 node/intentLog.ts）；
 * 命令跑完没被杀就在 stdout 打一行 COMPLETED <结果 JSON>，正常退出。
 *
 * 用法：tsx crashChild.ts '<{"dataDir":"…","op":"topics.rename","args":{…}}>'
 */
import { startKnowledgeService } from '../../node/runtime.js';
import { connect, serviceOptions } from './library.js';

async function main(): Promise<void> {
  const { dataDir, op, args, origin } = JSON.parse(process.argv[2] ?? '{}') as { dataDir: string; op: string; args: unknown; origin?: 'ui' | 'agent' };
  const s = await startKnowledgeService(serviceOptions(dataDir));
  await s.wiki.ready;
  const client = connect(s, origin ?? 'ui');
  const out = await client.request(op, args);
  process.stdout.write(`COMPLETED ${JSON.stringify(out)}\n`);
  client.close();
  s.close();
}

main().then(
  () => process.exit(0),
  (e: unknown) => {
    process.stderr.write(`FAILED ${e instanceof Error ? (e.stack ?? e.message) : String(e)}\n`);
    process.exit(2);
  },
);
