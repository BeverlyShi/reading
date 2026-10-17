/**
 * listTools.ts — ListTools 的应答：按界面语言给中文或英文版工具说明。
 *
 * 语言每次列工具时现读一次（settings 表的 ui_language，没有记录按中文）；Claude 只在开新对话时
 * 列工具，所以切语言后要开新对话才会换说明。单独成文件是为了不起 stdio、不开库也能测。
 */

import { toolDefs, type McpToolDefOut, type McpToolDeps } from '@reading/core/tools';

export async function listTools(deps: Pick<McpToolDeps, 'uiLanguage'>): Promise<{ tools: McpToolDefOut[] }> {
  return { tools: toolDefs(await deps.uiLanguage()) };
}
