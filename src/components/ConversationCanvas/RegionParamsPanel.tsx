/**
 * RegionParamsPanel.tsx — 模板区域的参数面板（画布布局模板 · 批 2）
 *
 * 控件由模板自己的 params 声明生成（number 滑块 / boolean 开关 / select / text），
 * 改一下就重跑一次 layout——参数是模板的旋钮，所见即所得才调得动。
 *
 * 滑块拖动期间每帧都会触发 change，而一次 change = 一次重渲 + 一次落库，所以数值型
 * 节流 100ms 提交：显示跟手（本地草稿），落库与重渲慢半拍。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ParamDecl, ParamValue, ParamValues } from '@/services/canvas/templateEngine';

/** 数值型的提交节流：够短到看着连续，够长到不把 Worker 与 SQLite 打满 */
const NUMBER_THROTTLE_MS = 100;

export function RegionParamsPanel({ decls, values, onChange }: {
  decls: Record<string, ParamDecl>;
  values: ParamValues;
  onChange: (next: ParamValues) => void;
}) {
  // 草稿是显示用的即时值；提交（onChange）可能被节流慢一拍
  const [draft, setDraft] = useState<ParamValues>(values);
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  // 外部改了参数（换代码 / 别处重置）时把草稿拉回来；正在拖的那次由节流自己收尾
  useEffect(() => {
    if (timerRef.current) return;
    setDraft(values);
  }, [values]);

  useEffect(() => () => {
    if (timerRef.current) clearTimeout(timerRef.current);
  }, []);

  const commit = useCallback((key: string, value: ParamValue, throttle: boolean) => {
    const next = { ...draftRef.current, [key]: value };
    setDraft(next);
    if (!throttle) {
      if (timerRef.current) { clearTimeout(timerRef.current); timerRef.current = null; }
      onChangeRef.current(next);
      return;
    }
    if (timerRef.current) return;
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      onChangeRef.current(draftRef.current);
    }, NUMBER_THROTTLE_MS);
  }, []);

  const keys = Object.keys(decls);

  return (
    <div className="tpl-params nodrag nowheel" onPointerDown={e => e.stopPropagation()}>
      {keys.length === 0 ? (
        <div className="tpl-params-empty">这个模板没有声明可调参数。</div>
      ) : keys.map(key => {
        const decl = decls[key];
        const value = draft[key] ?? decl.value;
        if (decl.options?.length) {
          return (
            <label key={key} className="tpl-param-row">
              <span className="tpl-param-label">{decl.label}</span>
              <select
                className="tpl-param-select"
                value={String(value)}
                onChange={e => commit(key, e.target.value, false)}
              >
                {decl.options.map(o => <option key={o} value={o}>{o}</option>)}
              </select>
            </label>
          );
        }
        if (decl.type === 'boolean') {
          return (
            <label key={key} className="tpl-param-row">
              <span className="tpl-param-label">{decl.label}</span>
              <input
                type="checkbox"
                className="tpl-param-switch"
                checked={!!value}
                onChange={e => commit(key, e.target.checked, false)}
              />
            </label>
          );
        }
        if (decl.type === 'text') {
          return (
            <label key={key} className="tpl-param-row">
              <span className="tpl-param-label">{decl.label}</span>
              <input
                type="text"
                className="tpl-param-text"
                value={String(value)}
                onChange={e => commit(key, e.target.value, false)}
                onKeyDown={e => e.stopPropagation()}
              />
            </label>
          );
        }
        return (
          <label key={key} className="tpl-param-row">
            <span className="tpl-param-label">
              {decl.label}
              <span className="tpl-param-value">{String(value)}</span>
            </span>
            <input
              type="range"
              className="tpl-param-range"
              min={decl.min ?? 0}
              max={decl.max ?? 100}
              step={decl.step ?? 1}
              value={Number(value)}
              onChange={e => commit(key, Number(e.target.value), true)}
            />
          </label>
        );
      })}
    </div>
  );
}
