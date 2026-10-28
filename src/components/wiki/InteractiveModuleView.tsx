import { useState } from 'react';
import { NodeViewWrapper, type NodeViewProps } from '@tiptap/react';
import { AlignCenter, AlignLeft, AlignRight, Code2, GripVertical, Trash2, Type } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { COUNTER_MODULE_HTML, validateModuleAttrs, type InteractiveModuleAttrs, type ModuleFormat } from '@/services/wiki/interactiveModule';
import { InteractiveModuleFrame } from './InteractiveModuleFrame';
import { validateModuleHtml } from './interactiveModuleRuntime';
import { TIMELINE_MODULE_CODE } from '@/services/wiki/reactModuleExample';

const WIDTH_PRESETS = [25, 33, 40, 50, 60, 75, 100];
const LAYOUTS = [
  { value: 'left', icon: AlignLeft, label: 'module.layoutLeft' },
  { value: 'block', icon: AlignCenter, label: 'module.layoutBlock' },
  { value: 'right', icon: AlignRight, label: 'module.layoutRight' },
] as const;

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
  const widthOptions = [...new Set([...WIDTH_PRESETS, attrs.width])].sort((a, b) => a - b);
  const setLayout = (layout: InteractiveModuleAttrs['layout']) =>
    updateAttributes({ layout, width: layout !== 'block' && attrs.width === 100 ? 50 : attrs.width });

  // 写代码时是一张完整的卡片：标题、格式、源码、显示
  if (editing && editable) {
    return (
      <NodeViewWrapper contentEditable={false} className={`not-prose overflow-hidden rounded-xl border bg-card text-card-foreground ${selected ? 'border-primary ring-2 ring-primary/20' : 'border-border'}`}>
        <div className="flex items-center gap-1 border-b border-border px-2 py-1.5">
          <span data-drag-handle className="cursor-grab text-muted-foreground" title={t('module.drag')}><GripVertical className="size-3.5" /></span>
          <Input aria-label={t('module.titleLabel')} className="h-7 min-w-0 flex-1 text-meta" value={attrs.title} maxLength={120} onChange={event => updateAttributes({ title: event.target.value })} />
          <Button variant="ghost" size="icon-xs" aria-label={t('module.delete')} onClick={deleteNode}><Trash2 className="size-3" /></Button>
        </div>
        <div className="grid gap-3 p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <select aria-label={t('module.codeFormat')} value={attrs.format} disabled={busy} className="rounded-md border border-input bg-background p-1 text-meta"
              onChange={event => updateAttributes({ format: event.target.value as ModuleFormat })}>
              <option value="react">React / JSX / TSX</option><option value="html">HTML / JavaScript</option>
            </select>
            <span className="text-meta text-muted-foreground">{t('module.pasteHint')}</span>
          </div>
          <textarea aria-label={t('module.code')} value={source} disabled={busy} spellCheck={false}
            className="min-h-52 w-full resize-y rounded-md border border-input bg-transparent p-3 font-mono text-meta outline-none focus:border-ring"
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
          {error && <p role="alert" className="text-meta text-destructive">{error}</p>}
          <div className="flex items-center justify-between gap-2">
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => saveSource(attrs.format === 'react' ? TIMELINE_MODULE_CODE : COUNTER_MODULE_HTML)}>{t('module.fillExample')}</Button>
            <Button size="sm" disabled={busy || !source.trim()} onClick={() => void show()}>{busy ? t('module.preparing') : t('module.show')}</Button>
          </div>
        </div>
      </NodeViewWrapper>
    );
  }

  // 平时只有模块本身；悬停、选中或正在改文字时上沿外浮出工具条（不挤动正文）
  const pinned = selected || textEditing;
  return (
    <NodeViewWrapper contentEditable={false}
      className={`group not-prose relative rounded-sm outline-offset-4 ${pinned ? 'outline-2 outline-primary/30' : editable ? 'hover:outline-1 hover:outline-border' : ''}`}>
      {editable && (
        // 浮在模块上沿之外；用下内边距而不是外边距留缝，鼠标从模块移上去途中不会断开悬停
        <div className={`absolute bottom-full z-10 pb-1.5 transition-opacity ${attrs.layout === 'right' ? 'right-0' : 'left-0'} ${pinned ? 'opacity-100' : 'pointer-events-none opacity-0 group-focus-within:pointer-events-auto group-focus-within:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100'}`}>
        <div role="toolbar" aria-label={t('module.toolbar')}
          className="flex items-center gap-0.5 whitespace-nowrap rounded-lg border border-border bg-background p-1 shadow-lg">
          <span data-drag-handle className="flex cursor-grab items-center px-0.5 text-muted-foreground" title={t('module.drag')}><GripVertical className="size-3.5" /></span>
          <span className="mx-0.5 h-4 w-px bg-border" />
          {LAYOUTS.map(({ value, icon: Icon, label }) => (
            <Button key={value} variant="ghost" size="icon-xs" aria-label={t(label)} title={t(label)} aria-pressed={attrs.layout === value}
              className={attrs.layout === value ? 'bg-accent text-foreground' : 'text-muted-foreground'} onClick={() => setLayout(value)}><Icon /></Button>
          ))}
          <select aria-label={t('module.widthLabel')} title={t('module.widthLabel')} value={attrs.width}
            className="h-6 rounded-md px-1 text-meta text-muted-foreground hover:bg-accent focus:outline-none"
            onChange={event => updateAttributes({ width: Number(event.target.value) })}>
            {widthOptions.map(width => <option key={width} value={width}>{width}%</option>)}
          </select>
          <span className="mx-0.5 h-4 w-px bg-border" />
          {/* 代码里没用 EditableText 就没有可改的字，不给这个按钮 */}
          {attrs.format === 'react' && /\bEditableText\b/.test(source) && (
            <Button variant="ghost" size="icon-xs" aria-pressed={textEditing}
              aria-label={textEditing ? t('module.finishTextEditing') : t('module.editText')}
              title={textEditing ? t('module.finishTextEditing') : t('module.textEditingHint')}
              className={textEditing ? 'bg-accent text-foreground' : 'text-muted-foreground'}
              onClick={() => setTextEditing(value => !value)}><Type className="size-3" /></Button>
          )}
          <Button variant="ghost" size="icon-xs" aria-label={t('module.editCode')} title={t('module.editCode')} className="text-muted-foreground"
            onClick={() => { setTextEditing(false); setEditing(true); setError(''); }}><Code2 className="size-3" /></Button>
          <Button variant="ghost" size="icon-xs" aria-label={t('module.delete')} title={t('module.delete')} className="text-muted-foreground" onClick={deleteNode}><Trash2 className="size-3" /></Button>
        </div>
        </div>
      )}
      {source
        ? <div className="overflow-hidden rounded-xl"><InteractiveModuleFrame html={attrs.html} code={attrs.code} format={attrs.format} title={attrs.title} state={attrs.state}
          texts={attrs.texts} textEditing={editable && textEditing} onTextsChange={editable ? texts => updateAttributes({ texts }) : undefined}
          onFinishTextEditing={() => setTextEditing(false)}
          onStateChange={editable ? state => updateAttributes({ state }) : undefined} /></div>
        : <div className="rounded-xl border border-dashed border-border px-4 py-8 text-ui text-muted-foreground">{t('module.empty')}</div>}
    </NodeViewWrapper>
  );
}
