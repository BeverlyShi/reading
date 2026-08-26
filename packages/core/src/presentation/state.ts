import { PRESENTATION_SCHEMA_VERSION } from './schemas.js';
import type {
  BlockPresentationState,
  CanvasPresentationState,
  CardPresentationState,
  JsonValue,
  ManagedAspectState,
  PresentationConflict,
  PresentationConflictKind,
  RegionPresentationState,
} from './types.js';

export interface PresentationAspectSnapshot {
  locked: number | boolean;
  last_ai_hash: string | null;
  last_ai_value_json: string | null;
}

export interface CanvasPresentationStateInput {
  topic_id: string;
  outline_version: number;
  presentation_version: number | null;
  is_empty: boolean;
  style_state: ManagedAspectState;
  regions: RegionPresentationState[];
  cards: CardPresentationState[];
  blocks: BlockPresentationState[];
  unmanaged_summary: CanvasPresentationState['unmanaged_summary'];
}

function canonical(value: JsonValue): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  return `{${Object.keys(value).sort().map(key =>
    `${JSON.stringify(key)}:${canonical(value[key]!)}`).join(',')}}`;
}

export function presentationHash(value: JsonValue): string {
  const input = canonical(value);
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return `fnv1a32:${(hash >>> 0).toString(16).padStart(8, '0')}`;
}

export function stablePresentationId(prefix: string, ...parts: string[]): string {
  return `${prefix}_${presentationHash(parts as JsonValue).slice(-8)}`;
}

export function aspectState(
  value: JsonValue,
  aspect?: PresentationAspectSnapshot,
): ManagedAspectState {
  const currentHash = presentationHash(value);
  return {
    user_modified: !!aspect?.last_ai_hash && aspect.last_ai_hash !== currentHash,
    locked: aspect?.locked === 1 || aspect?.locked === true,
    current_hash: currentHash,
    last_ai_hash: aspect?.last_ai_hash ?? null,
  };
}

export function aspectBaseValue(aspect?: PresentationAspectSnapshot): JsonValue | null {
  if (!aspect?.last_ai_value_json) return null;
  try {
    return JSON.parse(aspect.last_ai_value_json) as JsonValue;
  } catch {
    return null;
  }
}

export function detectPresentationConflict(input: {
  planId: string;
  targetPath: string;
  kind: PresentationConflictKind;
  currentValue: JsonValue;
  proposedValue: JsonValue;
  aspect?: PresentationAspectSnapshot;
  existing: boolean;
}): PresentationConflict | null {
  const currentHash = presentationHash(input.currentValue);
  const proposedHash = presentationHash(input.proposedValue);
  if (currentHash === proposedHash) return null;
  const baselineMissing = input.existing && !input.aspect?.last_ai_hash;
  const userModified = baselineMissing
    || (!!input.aspect?.last_ai_hash && input.aspect.last_ai_hash !== currentHash);
  const locked = input.aspect?.locked === 1 || input.aspect?.locked === true;
  if (!userModified && !locked) return null;
  return {
    conflict_id: stablePresentationId(
      'conflict', input.planId, input.targetPath, currentHash, proposedHash,
    ),
    plan_id: input.planId,
    target_path: input.targetPath,
    conflict_kind: locked ? 'locked' : input.kind,
    base_value: aspectBaseValue(input.aspect),
    user_value: input.currentValue,
    proposed_value: input.proposedValue,
    allowed_resolutions: ['keep_user', 'accept_ai', 'manual_merge'],
  };
}

export function buildCanvasPresentationState(
  input: CanvasPresentationStateInput,
): CanvasPresentationState {
  return { schema_version: PRESENTATION_SCHEMA_VERSION, ...input };
}
