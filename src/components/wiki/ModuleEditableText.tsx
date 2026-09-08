/** 只在模块沙箱使用；原位文本框继承文案样式，浏览器负责光标、换行和输入法。 */
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';

const subscribeTexts = (notify: () => void) => {
  window.addEventListener('reading:texts', notify);
  return () => window.removeEventListener('reading:texts', notify);
};
const subscribeEditing = (notify: () => void) => {
  window.addEventListener('reading:text-editing', notify);
  return () => window.removeEventListener('reading:text-editing', notify);
};

export function EditableText({ id, children, className }: { id: string; children: string; className?: string }) {
  const api = window.readingModule;
  const value = useSyncExternalStore(subscribeTexts, () => api.getText(id, children));
  const editing = useSyncExternalStore(subscribeEditing, () => api.isTextEditing());
  const [draft, setDraft] = useState(value);
  const composing = useRef(false);
  const [error, setError] = useState('');
  useEffect(() => { if (!composing.current) setDraft(value); }, [value]);
  const save = (next: string) => {
    setDraft(next);
    if (composing.current || next === api.getText(id, children)) return;
    try {
      api.setText(id, next);
      setError('');
    } catch (cause) {
      setDraft(api.getText(id, children));
      setError(cause instanceof Error ? cause.message : '文字保存失败');
    }
  };
  return <>
    <span data-module-text={id} className={className}
      style={{ display: 'inline-block', position: 'relative', minWidth: '1ch', maxWidth: '100%', whiteSpace: 'pre-wrap', overflowWrap: 'break-word' }}>
      {editing ? <>
        <span aria-hidden="true" style={{ visibility: 'hidden' }}>{draft + '\u200b'}</span>
        <textarea aria-label="编辑文字内容" value={draft} rows={1}
          style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', minHeight: '1em', padding: 0, margin: 0, border: 0, borderRadius: 0, resize: 'none', overflow: 'hidden', font: 'inherit', color: 'inherit', background: 'transparent', outline: '1px dashed currentColor', outlineOffset: 2 }}
          onChange={event => save(event.target.value)}
          onCompositionStart={() => { composing.current = true; }}
          onCompositionEnd={event => { composing.current = false; save(event.currentTarget.value); }}
          onBlur={event => { composing.current = false; save(event.currentTarget.value); }} />
      </> : value}
    </span>
    {error && <span role="alert" style={{ display: 'block', color: 'var(--destructive)' }}>{error}</span>}
  </>;
}
