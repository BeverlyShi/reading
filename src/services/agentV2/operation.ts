import type { FrozenTask } from './protocol';
import type { AgentRepository } from './services';
import { phaseOperation } from './services';

export class OperationInProgressError extends Error {
  constructor(public readonly operationId: string) {
    super(`Operation is already running: ${operationId}`);
    this.name = 'OperationInProgressError';
  }
}

export function operationId(taskId: string, phase: string, attempt = 0): string {
  return `${taskId}:${phase}:${attempt}`;
}

interface RunOperationOptions<T> {
  repository: AgentRepository;
  task: FrozenTask;
  phase: 'probe' | 'research' | 'answer' | 'review';
  operationId: string;
  attempt: number;
  recover: boolean;
  now: () => string;
  execute: () => Promise<T>;
  validate: (value: unknown) => asserts value is T;
}

export async function runIdempotentOperation<T>(options: RunOperationOptions<T>): Promise<T> {
  const claim = await options.repository.claimOperation(
    phaseOperation(
      options.task,
      options.phase,
      options.operationId,
      options.attempt,
      options.now(),
    ),
    options.recover,
  );
  if (claim.status === 'completed') {
    options.validate(claim.result);
    return claim.result;
  }
  if (claim.status === 'running') {
    throw new OperationInProgressError(options.operationId);
  }
  const result = await options.execute();
  options.validate(result);
  await options.repository.completeOperation(options.operationId, result, options.now());
  return result;
}
