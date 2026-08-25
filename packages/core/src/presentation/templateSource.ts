import { presentationHash } from './state.js';
import type { PresentationAssetRef, TemplateIntent } from './types.js';

interface BuiltinTemplateSourceSignature {
  id: TemplateIntent;
  length: number;
  hash: string;
}

/** 由 App 的七个真实运行时 source 生成；同时校验长度与完整 source 摘要，不信任可伪造 tag。 */
export const BUILTIN_TEMPLATE_SOURCE_SIGNATURES: BuiltinTemplateSourceSignature[] = [
  { id: 'general', length: 1560, hash: 'fnv1a32:22b669da' },
  { id: 'chronology', length: 2577, hash: 'fnv1a32:e54d4b45' },
  { id: 'comparison', length: 2164, hash: 'fnv1a32:8549764e' },
  { id: 'hierarchy', length: 2375, hash: 'fnv1a32:fc6f69cb' },
  { id: 'matrix', length: 2165, hash: 'fnv1a32:2e140b55' },
  { id: 'process', length: 1944, hash: 'fnv1a32:34ecc8fc' },
  { id: 'spatial', length: 1959, hash: 'fnv1a32:3c880fbe' },
];

export function builtinTemplateRefFromSource(
  source: string,
): PresentationAssetRef<'template'> | null {
  const hash = presentationHash(source);
  const match = BUILTIN_TEMPLATE_SOURCE_SIGNATURES.find(signature =>
    signature.length === source.length && signature.hash === hash);
  return match ? { kind: 'template', id: match.id, version: 1 } : null;
}
