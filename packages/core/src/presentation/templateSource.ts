import { presentationHash } from './state.js';
import type { PresentationAssetRef, TemplateIntent } from './types.js';

interface BuiltinTemplateSourceSignature {
  id: TemplateIntent;
  length: number;
  hash: string;
}

/**
 * 由 App 的七个真实运行时 source 生成；同时校验长度与完整 source 摘要，不信任可伪造 tag。
 *
 * 区域建出来那一刻就把 source 快照进库了，所以模板改一版就得在这里**追加**一条签名，
 * 老签名不能删——删了等于库里已有的区域一夜之间不再算内置资产（inspect 会把它们报成自定义）。
 * 同一个 id 有多条是常态，先匹配上哪条都指向同一个资产 ref。
 */
export const BUILTIN_TEMPLATE_SOURCE_SIGNATURES: BuiltinTemplateSourceSignature[] = [
  { id: 'general', length: 1560, hash: 'fnv1a32:22b669da' },
  { id: 'chronology', length: 2666, hash: 'fnv1a32:3f20aff5' },
  { id: 'comparison', length: 2255, hash: 'fnv1a32:784ea53d' },
  { id: 'hierarchy', length: 2375, hash: 'fnv1a32:fc6f69cb' },
  { id: 'matrix', length: 2207, hash: 'fnv1a32:5e6a2fb5' },
  { id: 'process', length: 1944, hash: 'fnv1a32:34ecc8fc' },
  { id: 'spatial', length: 2049, hash: 'fnv1a32:48b700dd' },
  // 画布资产 V2.1 批 1 之前的四份 source（皮肤里的字号/字体那时还是硬编码）
  { id: 'chronology', length: 2577, hash: 'fnv1a32:e54d4b45' },
  { id: 'comparison', length: 2164, hash: 'fnv1a32:8549764e' },
  { id: 'matrix', length: 2165, hash: 'fnv1a32:2e140b55' },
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
