/**
 * canvas/types.ts — 画布范围（scope）的类型与键（从 canvasService.ts 拆出）
 * 纯类型 + 常量，无运行时依赖，供 canvas/* 子模块与所有消费方引用。
 */

/**
 * 画布范围（BEV-157 / A-3）：一面画布锚定在「一本书」或「一个项目」。
 * book 镜头 = 单书画布；project 镜头 = 主题画布。
 */
export type ScopeKind = 'book' | 'project';
export interface CanvasScope { kind: ScopeKind; id: string }
/** scope 的稳定字符串键（并发守卫 / Map 键用），如 'book:xxx' / 'project:yyy' */
export const scopeKey = (s: CanvasScope): string => `${s.kind}:${s.id}`;
