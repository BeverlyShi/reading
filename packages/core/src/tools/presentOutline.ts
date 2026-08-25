import {
  validatePresentOutlineRequest,
  type PresentOutlineRequest,
} from '../presentation/index.js';
import { McpToolError, type McpPresentationWriteDeps } from './types.js';

/**
 * 工具层只拦结构错误；版本、资产、业务规则和冲突由 app 的原子应用器返回
 * applied / needs_decision / rejected，后两者仍是正常 MCP 结果。
 */
export async function presentOutline(
  args: Record<string, unknown>,
  deps: McpPresentationWriteDeps,
) {
  const validation = validatePresentOutlineRequest(args);
  if (!validation.valid || !validation.value) {
    const detail = validation.issues.map(issue => `${issue.path} ${issue.message}`).join('；');
    throw new McpToolError(`present_outline 请求结构不合法，本次没有写入：${detail}`);
  }
  return deps.applyOutlinePresentation(validation.value as PresentOutlineRequest);
}
