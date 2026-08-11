/**
 * AgentLabPage/SystemPromptPanel.tsx — 控制条下方的可折叠面板：编辑 system prompt 模板 + 预设管理
 *
 * 受控组件：模板文本、当前预设名都由 AgentLabPage 持有（跑 agent、导出 Trace 都要用到同一份
 * 状态），本组件只负责渲染与交互，不自己管数据源的真值。
 */

import { useMemo } from 'react';
import { cn } from '@/lib/utils';
import { AGENT_LAB_TOOLS } from './tools';
import { DEFAULT_PRESET_NAME, resolvePrompt, type PromptPreset } from './systemPrompt';

export function SystemPromptPanel({
  currentDateLine,
  bookTitle,
  template,
  onTemplateChange,
  presetName,
  presets,
  isDirty,
  onSelectPreset,
  onRestore,
  onSaveAs,
  onDelete,
}: {
  currentDateLine: string;
  bookTitle: string;
  template: string;
  onTemplateChange: (value: string) => void;
  presetName: string;
  presets: PromptPreset[];
  isDirty: boolean;
  onSelectPreset: (name: string) => void;
  onRestore: () => void;
  onSaveAs: () => void;
  onDelete: () => void;
}) {
  const resolvedPreview = useMemo(
    () => resolvePrompt(template, { currentDate: currentDateLine, bookTitle }),
    [template, currentDateLine, bookTitle],
  );
  const toolsPreview = useMemo(() => JSON.stringify(AGENT_LAB_TOOLS, null, 2), []);

  return (
    <details className="shrink-0 border-b border-border">
      <summary className="cursor-pointer select-none px-4 py-2 text-xs font-medium text-muted-foreground hover:bg-accent">
        System Prompt
        {isDirty && <span className="ml-1.5 text-warning">（未保存修改）</span>}
      </summary>

      <div className="px-4 pb-4 space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <label className="text-xs flex items-center gap-1.5">
            预设
            <select
              className="border rounded px-2 py-1 bg-background text-xs"
              value={presetName}
              onChange={e => onSelectPreset(e.target.value)}
            >
              {presets.map(p => (
                <option key={p.name} value={p.name}>{p.name}</option>
              ))}
            </select>
          </label>
          <button
            onClick={onRestore}
            className="text-xs px-2.5 py-1 rounded border border-border hover:bg-accent"
          >
            恢复默认
          </button>
          <button
            onClick={onSaveAs}
            className="text-xs px-2.5 py-1 rounded border border-border hover:bg-accent"
          >
            另存为预设
          </button>
          <button
            onClick={onDelete}
            disabled={presetName === DEFAULT_PRESET_NAME}
            className="text-xs px-2.5 py-1 rounded border border-border disabled:opacity-40 hover:bg-accent"
          >
            删除预设
          </button>
        </div>

        <textarea
          className="w-full border rounded px-3 py-2 bg-background text-xs font-mono resize-y"
          rows={10}
          value={template}
          onChange={e => onTemplateChange(e.target.value)}
          spellCheck={false}
        />

        <details className="text-xs">
          <summary className="cursor-pointer select-none text-muted-foreground">
            解析预览（当前日期 + 所选书，实时反映）
          </summary>
          <pre className={cn('mt-1.5 whitespace-pre-wrap rounded bg-muted p-2 text-[11px] leading-snug')}>
            {resolvedPreview}
          </pre>
        </details>

        <details className="text-xs">
          <summary className="cursor-pointer select-none text-muted-foreground">
            工具定义（只读，塑造模型行为的完整输入）
          </summary>
          <pre className="mt-1.5 overflow-x-auto rounded bg-muted p-2 text-[11px] leading-snug">
            {toolsPreview}
          </pre>
        </details>
      </div>
    </details>
  );
}
