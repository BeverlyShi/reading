/**
 * ComponentDataForm.tsx — 组件方块的数据表单（画布交互重构 · 批 2）
 *
 * 数据通道第一档：插入组件（或事后点「编辑数据」）时，按说明书声明的 fields 弹一张表单让
 * 用户手填。以后接「从卡片正文取数」「从画布节点取数」都是往这张表单里加来源，不改方块。
 *
 * 表单是 Dialog（活在编辑器之外的 portal 里），所以打开期间卡片的「点卡外退出编辑」必须停手，
 * 否则填到一半编辑器就被收走，插入落不回原来的光标处——这层拦截在 WritingCardNode。
 */
import { useEffect, useState } from 'react';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import type { JsonObject, JsonValue } from '@reading/core/presentation';
import type { ComponentField } from '@/services/canvas/componentManifest';
import { normalizeJsonObject } from '@/services/canvas/types';

export interface ComponentDataFormRequest {
  compName: string;
  fields: ComponentField[];
  data: JsonObject;
  onConfirm: (data: JsonObject) => void;
}

/** 表单只编辑说明书已知的标量字段；未知嵌套数据不进输入框，也不会被确认动作删掉。 */
export function componentFormValues(fields: ComponentField[], data: JsonObject): Record<string, string> {
  const values: Record<string, string> = {};
  fields.forEach(field => {
    values[field.key] = scalarText(data[field.key], field.default);
  });
  return values;
}

export function mergeComponentFormValues(data: JsonObject, values: Record<string, string>): JsonObject {
  return normalizeJsonObject({ ...data, ...values });
}

function scalarText(value: JsonValue | undefined, fallback: string): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (value === null) return '';
  return fallback;
}

export function ComponentDataForm({ request, onClose }: {
  request: ComponentDataFormRequest | null;
  onClose: () => void;
}) {
  const [values, setValues] = useState<Record<string, string>>({});

  // 每次换一份请求（插入新组件 / 编辑另一个方块）都重新预填，不留上一次的残值
  useEffect(() => {
    if (!request) return;
    setValues(componentFormValues(request.fields, request.data));
  }, [request]);

  const submit = () => {
    if (!request) return;
    request.onConfirm(mergeComponentFormValues(request.data, values));
    onClose();
  };

  return (
    <Dialog open={request !== null} onOpenChange={open => { if (!open) onClose(); }}>
      <DialogContent className="gap-0 rounded-2xl p-5 sm:max-w-[420px]">
        <DialogHeader>
          <DialogTitle className="text-base font-semibold">
            填写「{request?.compName || '组件'}」的数据
          </DialogTitle>
        </DialogHeader>
        <div className="mt-4 flex max-h-[50vh] flex-col gap-3 overflow-y-auto">
          {request?.fields.map(f => (
            <label key={f.key} className="flex flex-col gap-1.5">
              <span className="text-xs text-muted-foreground">{f.label}</span>
              <input
                className="h-8 rounded-lg border border-border bg-background px-2.5 text-[13px] outline-none focus:border-ring"
                value={values[f.key] ?? ''}
                onChange={e => setValues(v => ({ ...v, [f.key]: e.target.value }))}
                // Enter 直接确认（同 demo）：字段都是单行文本，没有换行的语义
                onKeyDown={e => {
                  e.stopPropagation();
                  if (e.key === 'Enter') { e.preventDefault(); submit(); }
                }}
              />
            </label>
          ))}
        </div>
        <div className="mt-5 flex justify-end gap-2">
          <Button variant="outline" size="sm" className="rounded-lg" onClick={onClose}>取消</Button>
          <Button size="sm" className="rounded-lg" onClick={submit}>确定</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
