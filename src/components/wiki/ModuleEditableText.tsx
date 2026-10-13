/** 只在模块沙箱使用；原位文本框继承文案样式，浏览器负责光标、换行和输入法。 */
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';

/** 沙箱读不到 app 的 i18n：宿主把界面语言写在启动脚本的 data-lang 上，沙箱自带这张中英小对照表 */
const SANDBOX_TEXTS = {
  zh: {
    saveFailed: '文字保存失败', // i18n-exception: 沙箱隔离 iframe 读不到 app 的 i18n，自带中英对照表
    editLabel: '编辑文字内容', // i18n-exception: 同上
    missingModule: (name: string) => `暂未提供依赖：${name}。请使用已支持的组件，或把组件实现放在同一段代码中。`, // i18n-exception: 同上
    noExport: '请使用 export default 或 export function Pattern() 导出要显示的组件', // i18n-exception: 同上
  },
  en: {
    saveFailed: 'Couldn\'t save the text',
    editLabel: 'Edit text',
    missingModule: (name: string) => `Dependency not available: ${name}. Use a supported component, or put the component's implementation in the same code.`,
    noExport: 'Export the component to display with export default or export function Pattern()',
  },
};

export function sandboxTexts() {
  const boot = document.querySelector<HTMLScriptElement>('script[data-token]');
  return SANDBOX_TEXTS[boot?.dataset.lang === 'en' ? 'en' : 'zh'];
}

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
      setError(cause instanceof Error ? cause.message : sandboxTexts().saveFailed);
    }
  };
  return <>
    <span data-module-text={id} className={className}
      style={{ display: 'inline-block', position: 'relative', minWidth: '1ch', maxWidth: '100%', whiteSpace: 'pre-wrap', overflowWrap: 'break-word' }}>
      {editing ? <>
        <span aria-hidden="true" style={{ visibility: 'hidden' }}>{draft + '\u200b'}</span>
        <textarea aria-label={sandboxTexts().editLabel} value={draft} rows={1}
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
