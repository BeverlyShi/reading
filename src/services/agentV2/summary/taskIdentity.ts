import type { TaskContract } from '../protocol';

function text(value: string): string {
  return value.normalize('NFKC').trim().replace(/\s+/g, ' ');
}

/**
 * Exact-duplicate identity. Only set-like scope targets are sorted; answer requirement order is
 * preserved because the requested presentation order may be semantic.
 */
export function taskIdentityKey(contract: TaskContract): string | null {
  if (!contract.resolvedQuestion) return null;
  const scope = contract.resolvedScope.status === 'resolved'
    ? {
        status: contract.resolvedScope.status,
        targets: contract.resolvedScope.targets
          .map(target => ({ type: target.type, ref: text(target.ref) }))
          .sort((a, b) => `${a.type}\0${a.ref}`.localeCompare(`${b.type}\0${b.ref}`)),
      }
    : { status: contract.resolvedScope.status };
  return JSON.stringify({
    resolvedQuestion: text(contract.resolvedQuestion),
    resolvedScope: scope,
    sourceConstraint: contract.sourceConstraint,
    evidenceGoal: contract.evidenceGoal ?? 'relevance',
    answerRequirements: contract.answerRequirements.map(requirement => ({
      type: requirement.type,
      value: text(requirement.value),
    })),
  });
}
