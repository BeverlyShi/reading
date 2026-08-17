/**
 * AgentLabPage/SystemPromptPanel.tsx — 控制条下方的可折叠面板：编辑 system prompt 模板 + 预设管理
 *
 * 受控组件：模板文本、当前预设名都由 AgentLabPage 持有（跑 agent、导出 Trace 都要用到同一份
 * 状态），本组件只负责渲染与交互，不自己管数据源的真值。另存为的名称草稿、删除的二次确认是
 * 瞬时交互状态，只活在本组件里——Tauri WebView 不支持 window.prompt/confirm，这两步确认只能
 * 用面板内联 UI 做。
 *
 * 生产口径开着时整块只读：那时跑的必须是生产模板本身，能编辑就意味着「Lab 与生产同题逐字
 * 相同」这句话随时可能不成立。
 */

import { useMemo, useState } from 'react';
import { cn } from '@/lib/utils';
import type { LastRealRunPrompt } from '@/services/agentV2/agent/promptOverride';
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
  outlineSection,
  onOutlineSectionChange,
  presetName,
  presets,
  isDirty,
  locked,
  activePresetName,
  lastRealRun,
  onSelectPreset,
  onRestore,
  onSaveAs,
  onDelete,
  onActivate,
  onDeactivate,
  onRefreshLastRun,
}: {
  /** 生产解析器（buildAgentSystemPrompt）对当前模板 + 当前任务包的解析结果，由页面算好传入 */
  resolvedPreview: string;
  /** 政策裁剪后模型真正看到的工具 schema JSON */
  toolsPreview: string;
  template: string;
  onTemplateChange: (value: string) => void;
  /** 提炼纪律段（{{outlineWorkflow}} 注入的那一段），与模板分开编辑 */
  outlineSection: string;
  onOutlineSectionChange: (value: string) => void;
  presetName: string;
  presets: PromptPreset[];
  isDirty: boolean;
  /** 生产口径：强制「默认」预设，编辑与预设管理一律禁用 */
  locked: boolean;
  /** 真实 app 当前生效的预设名；null = 真实链路跑的是生产 prompt */
  activePresetName: string | null;
  /** 最近一次真实运行（非 Lab 沙盒）发给模型的完整 prompt */
  lastRealRun: LastRealRunPrompt | null;
  onSelectPreset: (name: string) => void;
  onRestore: () => void;
  onSaveAs: (name: string) => void;
  onDelete: () => void;
  onActivate: () => void;
  onDeactivate: () => void;
  onRefreshLastRun: () => void;
}) {
  const stale = presets.find(p => p.name === presetName)?.stale === true;

  const [saveOpen, setSaveOpen] = useState(false);
  const [draftName, setDraftName] = useState('');
  const [deleteArmed, setDeleteArmed] = useState(false);

  const draft = draftName.trim();
  const draftIsDefault = draft === DEFAULT_PRESET_NAME;
  const draftExists = presets.some(p => p.name === draft);

  function resetPresetActions() {
    setSaveOpen(false);
    setDraftName('');
    setDeleteArmed(false);
  }

  function toggleSaveRow() {
    setDeleteArmed(false);
    if (saveOpen) {
      setSaveOpen(false);
      setDraftName('');
      return;
    }
    setDraftName(presetName === DEFAULT_PRESET_NAME ? '' : presetName);
    setSaveOpen(true);
  }

  function confirmSave() {
    if (!draft || draftIsDefault) return;
    onSaveAs(draft);
    setSaveOpen(false);
    setDraftName('');
  }

  /** 两步确认：第一次点只是「上膛」，第二次点才真删 */
  function handleDeleteClick() {
    setSaveOpen(false);
    setDraftName('');
    if (!deleteArmed) {
      setDeleteArmed(true);
      return;
    }
    setDeleteArmed(false);
    onDelete();
  }

  return (
    <details
      className="shrink-0 border-b border-border"
      onToggle={e => {
        if (!e.currentTarget.open) resetPresetActions();
      }}
    >
      <summary className="cursor-pointer select-none px-4 py-2 text-xs font-medium text-muted-foreground hover:bg-accent">
        System Prompt
        {locked && <span className="ml-1.5 text-muted-foreground">（生产口径：= 生产模板，只读）</span>}
        {!locked && isDirty && <span className="ml-1.5 text-warning">（未保存修改）</span>}
        {!locked && stale && <span className="ml-1.5 text-warning">（基于旧版生产模板）</span>}
        {activePresetName && <span className="ml-1.5 text-success">（真实 app 生效中：{activePresetName}）</span>}
      </summary>

      <div className="px-4 pb-4 space-y-3">
        {locked && (
          <div className="rounded border border-warning/40 bg-warning/10 px-2.5 py-1.5 text-[11px] text-warning">
            要试新 prompt 请关闭「生产口径」。
          </div>
        )}

        {/* 生效状态：这一条讲的不是 Lab 里跑什么，而是真实 app 的提炼链路此刻用哪份 prompt */}
        <div className="flex flex-wrap items-center gap-2 rounded border border-border px-2.5 py-1.5 text-[11px]">
          {activePresetName ? (
            <>
              <span className="text-success">真实 app 生效中：{activePresetName}</span>
              <button
                onClick={onDeactivate}
                className="ml-auto px-2 py-0.5 rounded border border-border hover:bg-accent"
              >
                取消生效
              </button>
            </>
          ) : (
            <span className="text-muted-foreground">真实 app 跑的是生产 prompt（没有生效预设）。</span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <label className="text-xs flex items-center gap-1.5">
            预设
            <select
              className="border rounded px-2 py-1 bg-background text-xs disabled:opacity-50"
              value={presetName}
              disabled={locked}
              onChange={e => {
                resetPresetActions();
                onSelectPreset(e.target.value);
              }}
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
            onClick={toggleSaveRow}
            disabled={locked}
            className={cn(
              'text-xs px-2.5 py-1 rounded border border-border disabled:opacity-40 hover:bg-accent',
              saveOpen && 'bg-accent',
            )}
          >
            另存为预设
          </button>
          <button
            onClick={handleDeleteClick}
            disabled={locked || presetName === DEFAULT_PRESET_NAME}
            className={cn(
              'text-xs px-2.5 py-1 rounded border border-border disabled:opacity-40 hover:bg-accent',
              deleteArmed && 'border-destructive/40 text-destructive',
            )}
          >
            {deleteArmed ? `确认删除「${presetName}」？` : '删除预设'}
          </button>
          {deleteArmed && (
            <button
              onClick={() => setDeleteArmed(false)}
              className="text-xs px-2 py-0.5 rounded border border-border hover:bg-accent"
            >
              取消
            </button>
          )}
          {/* 设为生效：把编辑区里这一份交给真实 app 的下一次运行（Lab 沙盒跑什么与它无关） */}
          <button
            onClick={onActivate}
            disabled={locked}
            className="text-xs px-2.5 py-1 rounded border border-border disabled:opacity-40 hover:bg-accent"
          >
            设为生效（真实 app）
          </button>
        </div>

        {/* 另存为的名称输入：覆盖已有预设不再二次确认，按钮文案本身就是确认 */}
        {saveOpen && !locked && (
          <div className="flex flex-wrap items-center gap-2">
            <input
              className="flex-1 min-w-[12rem] border rounded px-2 py-1 bg-background text-xs"
              value={draftName}
              placeholder="预设名称"
              autoFocus
              spellCheck={false}
              onChange={e => setDraftName(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Enter') confirmSave();
                if (e.key === 'Escape') toggleSaveRow();
              }}
            />
            <button
              onClick={confirmSave}
              disabled={!draft || draftIsDefault}
              className={cn(
                'text-xs px-2.5 py-1 rounded border border-border disabled:opacity-40 hover:bg-accent',
                draftExists && !draftIsDefault && 'border-warning/40 text-warning',
              )}
            >
              {draftExists && !draftIsDefault ? '覆盖已有预设' : '确认保存'}
            </button>
            <button
              onClick={toggleSaveRow}
              className="text-xs px-2.5 py-1 rounded border border-border hover:bg-accent"
            >
              取消
            </button>
            {draftIsDefault && (
              <span className="text-[11px] text-warning">「默认」预设不可覆盖，请换个名字</span>
            )}
          </div>
        )}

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

        {/* 提炼纪律段单独一块：调提炼质量改的是这一段，混在整份模板里改容易连带动到别处 */}
        <details className="text-xs">
          <summary className="cursor-pointer select-none text-muted-foreground">
            提炼纪律段（{'{{outlineWorkflow}}'} 注入；本轮没有研究主题时整段不出现）
          </summary>
          <textarea
            className="mt-1.5 w-full border rounded px-3 py-2 bg-background text-xs font-mono resize-y disabled:opacity-60"
            rows={10}
            value={outlineSection}
            disabled={locked}
            onChange={e => onOutlineSectionChange(e.target.value)}
            spellCheck={false}
          />
        </details>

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

        {/* 只读现场：真实 app 上一次到底发出去了什么（Lab 沙盒的运行不写这里） */}
        <details className="text-xs" onToggle={onRefreshLastRun}>
          <summary className="cursor-pointer select-none text-muted-foreground">
            最近一次真实运行的完整 prompt（只读）
            {lastRealRun && (
              <span className="ml-1.5">
                · {new Date(lastRealRun.at).toLocaleString('zh-CN')}
                · {lastRealRun.presetName ?? '生产 prompt'}
              </span>
            )}
          </summary>
          {lastRealRun ? (
            <pre className="mt-1.5 whitespace-pre-wrap rounded bg-muted p-2 text-[11px] leading-snug">
              {lastRealRun.text}
            </pre>
          ) : (
            <div className="mt-1.5 text-[11px] text-muted-foreground">
              还没有记录：在真实 app 里问一次（不是这里跑一次）之后再回来看。
            </div>
          )}
        </details>
      </div>
    </details>
  );
}
