/**
 * AgentLabPage/SystemPromptPanel.tsx — 控制条下方的可折叠面板：编辑 system prompt 模板 + 预设管理
 *
 * 受控组件：模板文本、当前预设名都由 AgentLabPage 持有（跑 agent、导出 Trace 都要用到同一份
 * 状态），本组件只负责渲染与交互，不自己管数据源的真值。
 *
 * 生产口径开着时整块只读：那时跑的必须是生产模板本身，能编辑就意味着「Lab 与生产同题逐字
 * 相同」这句话随时可能不成立。
 */

import { useMemo } from 'react';
import { cn } from '@/lib/utils';
import { DEFAULT_PRESET_NAME, DEFAULT_SYSTEM_PROMPT_TEMPLATE, type PromptPreset } from './systemPrompt';

/** 逐行对照：不引 diff 库，只按行号并排列出两侧内容，不同的行标出来 */
function TemplateLineDiff({ template }: { template: string }) {
  const rows = useMemo(() => {
    const mine = template.split('\n');
    const production = DEFAULT_SYSTEM_PROMPT_TEMPLATE.split('\n');
    const count = Math.max(mine.length, production.length);
    return Array.from({ length: count }, (_, i) => ({
      no: i + 1,
      mine: mine[i] ?? '',
      production: production[i] ?? '',
    })).filter(row => row.mine !== row.production);
  }, [template]);

  if (rows.length === 0) {
    return <div className="mt-1.5 text-[11px] text-muted-foreground">逐行对照：与当前生产模板没有差异。</div>;
  }
  return (
    <div className="mt-1.5 space-y-1.5 rounded bg-muted p-2 text-[11px] leading-snug">
      {rows.map(row => (
        <div key={row.no} className="space-y-0.5 font-mono">
          <div className="text-muted-foreground">第 {row.no} 行</div>
          <div className="whitespace-pre-wrap text-destructive">- 生产：{row.production || '（空行）'}</div>
          <div className="whitespace-pre-wrap text-success">+ 预设：{row.mine || '（空行）'}</div>
        </div>
      ))}
    </div>
  );
}

export function SystemPromptPanel({
  resolvedPreview,
  toolsPreview,
  template,
  onTemplateChange,
  presetName,
  presets,
  isDirty,
  locked,
  onSelectPreset,
  onRestore,
  onSaveAs,
  onDelete,
}: {
  /** 生产解析器（buildAgentSystemPrompt）对当前模板 + 当前任务包的解析结果，由页面算好传入 */
  resolvedPreview: string;
  /** 政策裁剪后模型真正看到的工具 schema JSON */
  toolsPreview: string;
  template: string;
  onTemplateChange: (value: string) => void;
  presetName: string;
  presets: PromptPreset[];
  isDirty: boolean;
  /** 生产口径：强制「默认」预设，编辑与预设管理一律禁用 */
  locked: boolean;
  onSelectPreset: (name: string) => void;
  onRestore: () => void;
  onSaveAs: () => void;
  onDelete: () => void;
}) {
  const stale = presets.find(p => p.name === presetName)?.stale === true;

  return (
    <details className="shrink-0 border-b border-border">
      <summary className="cursor-pointer select-none px-4 py-2 text-xs font-medium text-muted-foreground hover:bg-accent">
        System Prompt
        {locked && <span className="ml-1.5 text-muted-foreground">（生产口径：= 生产模板，只读）</span>}
        {!locked && isDirty && <span className="ml-1.5 text-warning">（未保存修改）</span>}
        {!locked && stale && <span className="ml-1.5 text-warning">（基于旧版生产模板）</span>}
      </summary>

      <div className="px-4 pb-4 space-y-3">
        {locked && (
          <div className="rounded border border-warning/40 bg-warning/10 px-2.5 py-1.5 text-[11px] text-warning">
            要试新 prompt 请关闭「生产口径」。
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2">
          <label className="text-xs flex items-center gap-1.5">
            预设
            <select
              className="border rounded px-2 py-1 bg-background text-xs disabled:opacity-50"
              value={presetName}
              disabled={locked}
              onChange={e => onSelectPreset(e.target.value)}
            >
              {presets.map(p => (
                <option key={p.name} value={p.name}>{p.name}{p.stale ? '（旧模板）' : ''}</option>
              ))}
            </select>
          </label>
          <button
            onClick={onRestore}
            disabled={locked}
            className="text-xs px-2.5 py-1 rounded border border-border disabled:opacity-40 hover:bg-accent"
          >
            恢复默认
          </button>
          <button
            onClick={onSaveAs}
            disabled={locked}
            className="text-xs px-2.5 py-1 rounded border border-border disabled:opacity-40 hover:bg-accent"
          >
            另存为预设
          </button>
          <button
            onClick={onDelete}
            disabled={locked || presetName === DEFAULT_PRESET_NAME}
            className="text-xs px-2.5 py-1 rounded border border-border disabled:opacity-40 hover:bg-accent"
          >
            删除预设
          </button>
        </div>

        {!locked && stale && (
          <details className="rounded border border-warning/40 bg-warning/10 px-2.5 py-1.5 text-[11px] text-warning">
            <summary className="cursor-pointer select-none">
              该预设基于旧版生产模板（生产模板已变更）——展开看逐行对照
            </summary>
            <TemplateLineDiff template={template} />
          </details>
        )}

        <textarea
          className="w-full border rounded px-3 py-2 bg-background text-xs font-mono resize-y disabled:opacity-60"
          rows={10}
          value={template}
          disabled={locked}
          onChange={e => onTemplateChange(e.target.value)}
          spellCheck={false}
        />

        <details className="text-xs">
          <summary className="cursor-pointer select-none text-muted-foreground">
            解析预览（生产解析器：当前日期 + 所选书 + 政策，实时反映）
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
