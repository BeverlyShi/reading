/**
 * AgentLabPage/SkillEditorPanel.tsx — 一个 skill 的文本编辑区（受控组件）
 *
 * Skill Lab 只调 skill 文本，不再编辑整份 system prompt 模板：模板是壳，skill 才是这一页
 * 要打磨的东西，把两者摆在一起编辑的结果永远是「调提炼质量时顺手动到了行为准则」。
 *
 * **试穿式**：这里的编辑只影响本次试跑，不落 localStorage、不写回生产——刷新即回生产版。
 * 定稿的动作是把文本交给开发写进 `src/services/prompts/skills/`，让它随代码走 review 与
 * 版本历史；Lab 自己存一份「生效中的 skill」只会让生产行为取决于某台机器的浏览器存储。
 */

import { cn } from '@/lib/utils';

export function SkillEditorPanel({
  label,
  placeholderName,
  text,
  productionText,
  onChange,
  onRestore,
  resolvedPreview,
  toolsPreview,
}: {
  /** 折叠条上的标题，如「提炼 skill（{{outlineWorkflow}} 注入）」 */
  label: string;
  /** 定稿时该写回的生产文件路径，说明文案里逐字点名 */
  placeholderName: string;
  text: string;
  /** 生产版原文，用来判「已偏离」与「恢复」 */
  productionText: string;
  onChange: (value: string) => void;
  onRestore: () => void;
  /** 生产解析器对当前 skill 文本 + 当前任务包的解析结果，由页面算好传入；
   * 缺省即这份 skill 就是原样发出去的 system prompt（写作 skill 不经模板解析），不摆空面板 */
  resolvedPreview?: string;
  /** 政策裁剪后模型真正看到的工具 schema JSON；缺省即这份 skill 跑在没有工具的调用里 */
  toolsPreview?: string;
}) {
  const dirty = text !== productionText;

  return (
    <details className="shrink-0 border-b border-border" open>
      <summary className="cursor-pointer select-none px-4 py-2 text-xs font-medium text-muted-foreground hover:bg-accent">
        {label}
        {dirty && <span className="ml-1.5 text-warning">（已偏离生产版）</span>}
      </summary>

      <div className="px-4 pb-4 space-y-3">
        <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
          <span>
            编辑只影响本次试跑，不写回生产（刷新即回生产版）。调好后把文本交给开发写回 {placeholderName}。
          </span>
          <button
            onClick={onRestore}
            disabled={!dirty}
            className="ml-auto text-xs px-2.5 py-1 rounded border border-border disabled:opacity-40 hover:bg-accent"
          >
            恢复生产版
          </button>
        </div>

        <textarea
          className={cn(
            'w-full border rounded px-3 py-2 bg-background text-xs font-mono resize-y',
            dirty && 'border-warning/40',
          )}
          rows={16}
          value={text}
          onChange={e => onChange(e.target.value)}
          spellCheck={false}
        />

        {resolvedPreview !== undefined && (
          <details className="text-xs">
            <summary className="cursor-pointer select-none text-muted-foreground">
              解析预览（生产解析器：当前日期 + 所选主题 + 政策，实时反映）
            </summary>
            <pre className="mt-1.5 whitespace-pre-wrap rounded bg-muted p-2 text-[11px] leading-snug">
              {resolvedPreview}
            </pre>
          </details>
        )}

        {toolsPreview !== undefined && (
          <details className="text-xs">
            <summary className="cursor-pointer select-none text-muted-foreground">
              工具定义（只读，塑造模型行为的完整输入）
            </summary>
            <pre className="mt-1.5 overflow-x-auto rounded bg-muted p-2 text-[11px] leading-snug">
              {toolsPreview}
            </pre>
          </details>
        )}
      </div>
    </details>
  );
}
