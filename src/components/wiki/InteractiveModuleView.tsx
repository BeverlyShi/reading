import { useState } from 'react';
import { NodeViewWrapper, type NodeViewProps } from '@tiptap/react';
import { Code2, GripVertical, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { COUNTER_MODULE_HTML, validateModuleAttrs, type InteractiveModuleAttrs, type ModuleFormat } from '@/services/wiki/interactiveModule';
import { InteractiveModuleFrame } from './InteractiveModuleFrame';
import { validateModuleHtml } from './interactiveModuleRuntime';
import { TIMELINE_MODULE_CODE } from '@/services/wiki/reactModuleExample';

export function InteractiveModuleView({ node, editor, selected, updateAttributes, deleteNode }: NodeViewProps) {
  const { t } = useTranslation('editor');
  const attrs = node.attrs as InteractiveModuleAttrs;
  const source = attrs.format === 'react' ? attrs.code : attrs.html;
  const [editing, setEditing] = useState(!source.trim());
  const [textEditing, setTextEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const saveSource = (value: string, format = attrs.format) => {
    const patch = { format, [format === 'react' ? 'code' : 'html']: value };
    try {
      validateModuleAttrs(patch);
      updateAttributes(patch);
      setError('');
    } catch (cause) { setError(cause instanceof Error ? cause.message : t('module.invalidCode')); }
  };
  const show = async () => {
    setBusy(true);
    setError('');
    try {
      validateModuleAttrs(attrs as unknown as Record<string, unknown>);
      if (attrs.format === 'react') await (await import('./reactModuleCompiler')).compileReactModule(source);
      else validateModuleHtml(source);
      setEditing(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('module.invalidCode'));
    } finally { setBusy(false); }
  };
  const editable = editor.isEditable;
  return (
    <NodeViewWrapper contentEditable={false} className={`not-prose overflow-hidden rounded-xl border bg-card text-card-foreground ${selected ? 'border-primary ring-2 ring-primary/20' : 'border-border'}`}>
      <div className="flex items-center gap-1 border-b border-border px-2 py-1.5">
        {editable && <span data-drag-handle className="cursor-grab text-muted-foreground" title={t('module.drag')}><GripVertical className="size-3.5" /></span>}
        {editing && editable
          ? <Input aria-label={t('module.titleLabel')} className="h-7 min-w-0 flex-1 text-[11px]" value={attrs.title} maxLength={120} onChange={event => updateAttributes({ title: event.target.value })} />
          : <span className="min-w-0 flex-1 truncate px-1 text-[11px] font-semibold">{attrs.title}</span>}
        {editable && <>
          {!editing && attrs.format === 'react' && <Button variant="ghost" size="sm" aria-pressed={textEditing} onClick={() => setTextEditing(value => !value)}>{textEditing ? t('module.finishTextEditing') : t('module.editText')}</Button>}
          <Button variant="ghost" size="icon-xs" aria-label={t('module.editCode')} onClick={() => { setTextEditing(false); setEditing(true); setError(''); }}><Code2 /></Button>
          <Button variant="ghost" size="icon-xs" aria-label={t('module.delete')} onClick={deleteNode}><Trash2 /></Button>
        </>}
      </div>
      {editable && <div className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2 text-[11px] text-muted-foreground">
        <select aria-label={t('module.layout')} value={attrs.layout} className="min-w-0 rounded border border-input bg-background p-1 text-foreground"
          onChange={event => {
            const layout = event.target.value as InteractiveModuleAttrs['layout'];
            updateAttributes({ layout, width: layout !== 'block' && attrs.width === 100 ? 50 : attrs.width });
          }}>
          <option value="block">{t('module.layoutBlock')}</option><option value="left">{t('module.layoutLeft')}</option><option value="right">{t('module.layoutRight')}</option>
        </select>
        <label className="flex min-w-0 items-center gap-1">{t('module.width')}
          <input aria-label={t('module.widthLabel')} type="range" min={25} max={100} step={5} value={attrs.width} className="w-16"
            onChange={event => updateAttributes({ width: Number(event.target.value) })} />
          <span>{attrs.width}%</span>
        </label>
      </div>}
      {textEditing && !editing && editable && <p className="border-b border-border px-3 py-2 text-[11px] text-muted-foreground">{t('module.textEditingHint')}</p>}
      {editing && editable ? <div className="grid gap-3 p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <select aria-label={t('module.codeFormat')} value={attrs.format} disabled={busy} className="rounded border border-input bg-background p-1 text-[11px]"
            onChange={event => updateAttributes({ format: event.target.value as ModuleFormat })}>
            <option value="react">React / JSX / TSX</option><option value="html">HTML / JavaScript</option>
          </select>
          <span className="text-[11px] text-muted-foreground">{t('module.pasteHint')}</span>
        </div>
        <textarea aria-label={t('module.code')} value={source} disabled={busy} spellCheck={false}
          className="min-h-52 w-full resize-y rounded-md border border-input bg-transparent p-3 font-mono text-[11px] outline-none focus:border-ring"
          placeholder={attrs.format === 'react' ? t('module.reactPlaceholder') : t('module.htmlPlaceholder')}
          onChange={event => saveSource(event.target.value)}
          onPaste={event => {
            const value = event.clipboardData.getData('text/plain');
            const element = event.currentTarget;
            if (!source || (element.selectionStart === 0 && element.selectionEnd === source.length)) {
              const format: ModuleFormat = value.trimStart().startsWith('<') ? 'html' : 'react';
              if (format !== attrs.format) { event.preventDefault(); saveSource(value, format); }
            }
          }} />
        {error && <p role="alert" className="text-[11px] text-destructive">{error}</p>}
        <div className="flex items-center justify-between gap-2">
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => saveSource(attrs.format === 'react' ? TIMELINE_MODULE_CODE : COUNTER_MODULE_HTML)}>{t('module.fillExample')}</Button>
          <Button size="sm" disabled={busy || !source.trim()} onClick={() => void show()}>{busy ? t('module.preparing') : t('module.show')}</Button>
        </div>
      </div> : source ? <InteractiveModuleFrame html={attrs.html} code={attrs.code} format={attrs.format} title={attrs.title} state={attrs.state}
        texts={attrs.texts} textEditing={editable && textEditing} onTextsChange={editable ? texts => updateAttributes({ texts }) : undefined}
        onStateChange={editable ? state => updateAttributes({ state }) : undefined} />
        : <div className="px-4 py-8 text-[13px] text-muted-foreground">{t('module.empty')}</div>}
    </NodeViewWrapper>
  );
}
