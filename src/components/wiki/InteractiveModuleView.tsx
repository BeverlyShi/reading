import { useState } from 'react';
import { NodeViewWrapper, type NodeViewProps } from '@tiptap/react';
import { Code2, GripVertical, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { COUNTER_MODULE_HTML, validateModuleAttrs, type InteractiveModuleAttrs, type ModuleFormat } from '@/services/wiki/interactiveModule';
import { InteractiveModuleFrame } from './InteractiveModuleFrame';
import { validateModuleHtml } from './interactiveModuleRuntime';
import { TIMELINE_MODULE_CODE } from '@/services/wiki/reactModuleExample';

export function InteractiveModuleView({ node, editor, selected, updateAttributes, deleteNode }: NodeViewProps) {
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
    } catch (cause) { setError(cause instanceof Error ? cause.message : '模块代码不合法'); }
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
      setError(cause instanceof Error ? cause.message : '模块代码不合法');
    } finally { setBusy(false); }
  };
  const editable = editor.isEditable;
  return (
    <NodeViewWrapper contentEditable={false} className={`not-prose overflow-hidden rounded-xl border bg-card text-card-foreground ${selected ? 'border-primary ring-2 ring-primary/20' : 'border-border'}`}>
      <div className="flex items-center gap-1 border-b border-border px-2 py-1.5">
        {editable && <span data-drag-handle className="cursor-grab text-muted-foreground" title="拖动模块"><GripVertical className="size-3.5" /></span>}
        {editing && editable
          ? <Input aria-label="模块标题" className="h-7 min-w-0 flex-1 text-[11px]" value={attrs.title} maxLength={120} onChange={event => updateAttributes({ title: event.target.value })} />
          : <span className="min-w-0 flex-1 truncate px-1 text-[11px] font-semibold">{attrs.title}</span>}
        {editable && <>
          {!editing && attrs.format === 'react' && <Button variant="ghost" size="sm" aria-pressed={textEditing} onClick={() => setTextEditing(value => !value)}>{textEditing ? '完成文字编辑' : '编辑文字'}</Button>}
          <Button variant="ghost" size="icon-xs" aria-label="编辑代码" onClick={() => { setTextEditing(false); setEditing(true); setError(''); }}><Code2 /></Button>
          <Button variant="ghost" size="icon-xs" aria-label="删除模块" onClick={deleteNode}><Trash2 /></Button>
        </>}
      </div>
      {editable && <div className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2 text-[11px] text-muted-foreground">
        <select aria-label="模块排版" value={attrs.layout} className="min-w-0 rounded border border-input bg-background p-1 text-foreground"
          onChange={event => {
            const layout = event.target.value as InteractiveModuleAttrs['layout'];
            updateAttributes({ layout, width: layout !== 'block' && attrs.width === 100 ? 50 : attrs.width });
          }}>
          <option value="block">独占一行</option><option value="left">靠左环绕</option><option value="right">靠右环绕</option>
        </select>
        <label className="flex min-w-0 items-center gap-1">宽度
          <input aria-label="模块宽度" type="range" min={25} max={100} step={5} value={attrs.width} className="w-16"
            onChange={event => updateAttributes({ width: Number(event.target.value) })} />
          <span>{attrs.width}%</span>
        </label>
      </div>}
      {textEditing && !editing && editable && <p className="border-b border-border px-3 py-2 text-[11px] text-muted-foreground">点击虚线内的文字即可修改，自动保存；完成后恢复模块交互。</p>}
      {editing && editable ? <div className="grid gap-3 p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <select aria-label="代码格式" value={attrs.format} disabled={busy} className="rounded border border-input bg-background p-1 text-[11px]"
            onChange={event => updateAttributes({ format: event.target.value as ModuleFormat })}>
            <option value="react">React / JSX / TSX</option><option value="html">HTML / JavaScript</option>
          </select>
          <span className="text-[11px] text-muted-foreground">粘贴代码，点击显示</span>
        </div>
        <textarea aria-label="模块代码" value={source} disabled={busy} spellCheck={false}
          className="min-h-52 w-full resize-y rounded-md border border-input bg-transparent p-3 font-mono text-[11px] outline-none focus:border-ring"
          placeholder={attrs.format === 'react' ? 'import { Button } from "@/components/ui/button"\n\nexport function Pattern() {\n  return <Button>点击我</Button>\n}' : '粘贴包含样式和脚本的 HTML…'}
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
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => saveSource(attrs.format === 'react' ? TIMELINE_MODULE_CODE : COUNTER_MODULE_HTML)}>填入示例</Button>
          <Button size="sm" disabled={busy || !source.trim()} onClick={() => void show()}>{busy ? '正在准备…' : '显示'}</Button>
        </div>
      </div> : source ? <InteractiveModuleFrame html={attrs.html} code={attrs.code} format={attrs.format} title={attrs.title} state={attrs.state}
        texts={attrs.texts} textEditing={editable && textEditing} onTextsChange={editable ? texts => updateAttributes({ texts }) : undefined}
        onStateChange={editable ? state => updateAttributes({ state }) : undefined} />
        : <div className="px-4 py-8 text-[13px] text-muted-foreground">尚未添加模块代码</div>}
    </NodeViewWrapper>
  );
}
