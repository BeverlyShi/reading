/**
 * AgentLabPage/SkillEditorPanel.tsx — 一个 skill 的文本编辑区（受控组件）+ 预设与生效状态
 *
 * Skill Lab 只调 skill 文本，不再编辑整份 system prompt 模板：模板是壳，skill 才是这一页
 * 要打磨的东西，把两者摆在一起编辑的结果永远是「调提炼质量时顺手动到了行为准则」。
 *
 * 编辑框默认仍是**试穿式**：改了只影响本次试跑，刷新即回生产版。想让实际业务链路也用上
 * 这一版，得走两步——先「保存为预设」（命名，存本机），再【应用】（把那份文本快照成生效的
 * 覆盖，见 services/prompts/skills/skillPresetStore）。所以面板顶上常驻一行「当前生效」：
 * 实际链路跑的是官方默认还是某个预设，必须一眼看得见，不能靠记忆。
 *
 * 覆盖是过渡态：定稿仍该把文本写回 `src/services/prompts/skills/`，让它随代码走 review 与
 * 版本历史；长期挂着覆盖等于让生产行为取决于某台机器的浏览器存储。
 */

import { useCallback, useEffect, useState } from 'react';
import { cn } from '@/lib/utils';
import {
  applySkillOverride,
  clearSkillOverride,
  deleteSkillPreset,
  getActiveSkillOverride,
  listSkillPresets,
  saveSkillPreset,
  type ActiveSkillOverride,
  type SkillId,
  type SkillPreset,
} from '@/services/prompts/skills/skillPresetStore';

const DATE_FORMAT = new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric' });

export function SkillEditorPanel({
  label,
  skillId,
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
  /** 预设与生效覆盖按这个 id 分键存储 */
  skillId: SkillId;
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

  const [presets, setPresets] = useState<SkillPreset[]>([]);
  const [override, setOverride] = useState<ActiveSkillOverride | null>(null);
  const [presetName, setPresetName] = useState('');

  // 存储是同步的，每次操作后整体重读一遍就够（预设最多十来条），不做增量维护
  const refresh = useCallback(() => {
    setPresets(listSkillPresets(skillId));
    setOverride(getActiveSkillOverride(skillId));
  }, [skillId]);

  useEffect(() => { refresh(); }, [refresh]);

  function handleSave() {
    const name = presetName.trim();
    if (!name) return;
    saveSkillPreset(skillId, name, text);
    setPresetName('');
    refresh();
  }

  return (
    <details className="shrink-0 border-b border-border" open>
      <summary className="cursor-pointer select-none px-4 py-2 text-xs font-medium text-muted-foreground hover:bg-accent">
        {label}
        {dirty && <span className="ml-1.5 text-warning">（已偏离生产版）</span>}
      </summary>

      <div className="px-4 pb-4 space-y-3">
        <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
          <span>
            编辑默认只影响本次试跑；保存为预设并【应用】后才影响实际链路。定稿仍建议把文本
            写回 {placeholderName} 走版本历史。
          </span>
          <button
            onClick={onRestore}
            disabled={!dirty}
            className="ml-auto text-xs px-2.5 py-1 rounded border border-border disabled:opacity-40 hover:bg-accent"
          >
            编辑框恢复生产版
          </button>
        </div>

        {/* 实际链路当前跑的是哪一份，常驻显示 */}
        <div className="flex flex-wrap items-center gap-2 text-xs">
          {override ? (
            <span className="text-warning">
              当前生效：预设「{override.presetName}」（{DATE_FORMAT.format(override.appliedAt)}应用）
            </span>
          ) : (
            <span className="text-muted-foreground">当前生效：官方默认</span>
          )}
          <button
            onClick={() => { clearSkillOverride(skillId); refresh(); }}
            disabled={!override}
            className="text-xs px-2.5 py-1 rounded border border-border disabled:opacity-40 hover:bg-accent"
          >
            实际链路恢复官方默认
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <input
            className="border rounded px-2 py-1 bg-background text-xs"
            placeholder="预设名字（同名即覆盖）"
            value={presetName}
            onChange={e => setPresetName(e.target.value)}
          />
          <button
            onClick={handleSave}
            disabled={!presetName.trim()}
            className="text-xs px-2.5 py-1 rounded border border-border disabled:opacity-40 hover:bg-accent"
          >
            保存为预设
          </button>
        </div>

        {presets.length > 0 && (
          <div className="space-y-1">
            {presets.map(preset => (
              <div key={preset.id} className="flex flex-wrap items-center gap-2 text-xs">
                <span className="truncate max-w-[16rem]">{preset.name}</span>
                <span className="text-[11px] text-muted-foreground">
                  {DATE_FORMAT.format(preset.savedAt)}保存
                </span>
                <button
                  onClick={() => { applySkillOverride(skillId, preset); refresh(); }}
                  className="ml-auto text-xs px-2.5 py-1 rounded border border-border hover:bg-accent"
                >
                  应用
                </button>
                <button
                  onClick={() => onChange(preset.text)}
                  className="text-xs px-2.5 py-1 rounded border border-border hover:bg-accent"
                >
                  载入编辑框
                </button>
                <button
                  onClick={() => { deleteSkillPreset(skillId, preset.id); refresh(); }}
                  className="text-xs px-2.5 py-1 rounded border border-border hover:bg-accent"
                >
                  删除
                </button>
              </div>
            ))}
          </div>
        )}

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
