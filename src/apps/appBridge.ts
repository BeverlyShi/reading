import { appCatalogEntry } from '@reading/core/apps/catalog';
import { currentUiLanguage } from '@/i18n';
import { useAppDockStore } from '@/stores/appDockStore';
import { describeNotesCall, runNotesTool } from './notes/tools';
import { currentAppScene } from './scene';

/**
 * 助手调应用的 app 侧入口（mcpBridgeService 的分发转到这里）：
 * - app_scene：哪些应用在场（见 scene.ts）
 * - open_app {app}：在右侧面板打开（问用户那一步在助手侧做完了）
 * - app_tool {app, tool, args}：执行应用的工具；出错回 { error }
 * - app_tool_label {app, tool, args}：问用户前给这次调用一个短名字（删哪条便签）
 */

interface AppToolHandler {
  run(tool: string, args: Record<string, unknown>): Promise<unknown>;
  label(tool: string, args: Record<string, unknown>): Promise<string | null>;
}

const HANDLERS: Record<string, AppToolHandler> = {
  notes: { run: runNotesTool, label: describeNotesCall },
};

export const APP_BRIDGE_TOOLS: readonly string[] = ['app_scene', 'open_app', 'app_tool', 'app_tool_label'];

function str(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function asArgs(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function unknownApp(id: string): Error {
  const en = currentUiLanguage() === 'en';
  // i18n-exception: 返回给助手的工具结果
  return new Error(en ? `Unknown app "${id}"` : `没有应用「${id}」`);
}

export async function executeAppBridge(tool: string, args: Record<string, unknown>): Promise<unknown> {
  switch (tool) {
    case 'app_scene':
      return currentAppScene();
    case 'open_app': {
      const id = str(args.app);
      if (!appCatalogEntry(id)) throw unknownApp(id);
      useAppDockStore.getState().open(id);
      return { ok: true };
    }
    case 'app_tool': {
      const id = str(args.app);
      const handler = HANDLERS[id];
      if (!handler) return { error: unknownApp(id).message };
      try {
        return await handler.run(str(args.tool), asArgs(args.args));
      } catch (e) {
        return { error: e instanceof Error ? e.message : String(e) };
      }
    }
    case 'app_tool_label': {
      const handler = HANDLERS[str(args.app)];
      try {
        return { label: handler ? await handler.label(str(args.tool), asArgs(args.args)) : null };
      } catch {
        return { label: null };
      }
    }
    default:
      throw new Error(`Unknown app bridge call "${tool}"`);
  }
}
