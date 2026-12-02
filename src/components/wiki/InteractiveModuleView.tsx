import { useMemo, useState } from 'react';
import { NodeViewWrapper, type NodeViewProps } from '@tiptap/react';
import { Blocks, Code, GripVertical, Trash2, Type } from '@/components/ui/icons';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { COUNTER_MODULE_HTML, validateModuleAttrs, type InteractiveModuleAttrs, type ModuleFormat } from '@/services/wiki/interactiveModule';
import { ModuleFrame } from '@/components/ui/module-frame';
import { InteractiveModuleFrame } from './InteractiveModuleFrame';
import { ModuleToolbar, moduleWrapperClass, type ModuleAccess } from './ModuleToolbar';
import { LiveModuleSlot } from './LiveModuleSlot';
import { useAgentStore } from '@/stores/agentStore';
import { AiCompanionIcon } from '@/components/agent/AiCompanionIcon';
import { KEEP_AGENT_OPEN } from '@/services/aiCompanion';
import { validateModuleHtml } from './interactiveModuleRuntime';
import { TIMELINE_MODULE_CODE } from '@/services/wiki/reactModuleExample';
import { isPlanOnlyModule, normalizeModulePermissions } from '@reading/core/wikiModuleSpec';
import { topicDirOf, topicDirsOfTree } from '@/services/wiki/wikiLayout';
import { useWikiIndexStore } from '@/stores/wikiIndexStore';
import { useWikiStore } from '@/stores/wikiStore';
import { useWikiEditorContext } from './wikiEditorContext';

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
  const { rel, onOpenPage } = useWikiEditorContext();
  const indexTopicDirs = useWikiIndexStore(s => s.index.topicDirs);
  const tree = useWikiStore(s => s.tree);
  // 主题目录集合同文件监听的口径：索引里有就用索引的，否则从文件树推
  const topic = useMemo(() => {
    if (!rel) return null;
    return topicDirOf(rel, indexTopicDirs && indexTopicDirs.size > 0 ? indexTopicDirs : topicDirsOfTree(tree));
  }, [rel, indexTopicDirs, tree]);
  const permissions = useMemo(() => normalizeModulePermissions(attrs.permissions), [attrs.permissions]);
  const access = useMemo<ModuleAccess | undefined>(() => (permissions.length > 0
    ? { page: rel, topic, id: attrs.id ?? null, title: attrs.title, permissions, builtin: isPlanOnlyModule(attrs.format, attrs.code) }
    : undefined), [permissions, rel, topic, attrs.id, attrs.title, attrs.format, attrs.code]);

  // 写代码时是一张完整的卡片：标题、格式、源码、显示
  if (editing && editable) {
    return (
      <NodeViewWrapper contentEditable={false} className={`not-prose overflow-hidden rounded-xl border border-border bg-card text-card-foreground ${selected ? 'ring-2 ring-foreground/15' : ''}`}>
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

  // 平时是统一外框（名称行 + 模块）；可编辑文档里悬停、选中或正在改文字时上沿外浮出工具条（不挤动正文）
  const pinned = selected || textEditing;
  return (
    <NodeViewWrapper contentEditable={false} className={moduleWrapperClass(editable && pinned)}>
      {editable && (
        <ModuleToolbar pinned={pinned} layout={attrs.layout} width={attrs.width} onChange={updateAttributes} onDelete={deleteNode} access={access}>
          {/* 代码里没用 EditableText 就没有可改的字，不给这个按钮 */}
          {attrs.format === 'react' && /\bEditableText\b/.test(source) && (
            <Button variant="ghost" size="icon-xs" aria-pressed={textEditing}
              aria-label={textEditing ? t('module.finishTextEditing') : t('module.editText')}
              title={textEditing ? t('module.finishTextEditing') : t('module.textEditingHint')}
              className={textEditing ? 'bg-accent text-foreground' : 'text-muted-foreground'}
              onClick={() => setTextEditing(value => !value)}><Type className="size-3" /></Button>
          )}
          {/* 同正文浮条的「AI 伴读」：橙绿小球 + 文字，页面里叫助手帮忙都是这一个样子 */}
          <button type="button" title={t('module.askAssistant')} {...KEEP_AGENT_OPEN}
            className="flex h-6 items-center gap-1 rounded-md px-2 text-xs text-foreground transition-colors hover:bg-muted"
            onClick={() => {
              setTextEditing(false);
              const agent = useAgentStore.getState();
              agent.setPanelOpen(true);
              agent.setDraft(t('module.askAssistantDraft', { title: attrs.title || t('module.placeholder') }));
            }}><AiCompanionIcon />{t('bubble.ask')}</button>
          <Button variant="ghost" size="icon-xs" aria-label={t('module.editCode')} title={t('module.editCode')} className="text-muted-foreground"
            onClick={() => { setTextEditing(false); setEditing(true); setError(''); }}><Code className="size-3" /></Button>
        </ModuleToolbar>
      )}
      <ModuleFrame icon={<Blocks className="size-3" />} title={attrs.title || t('module.placeholder')}>
        {source
          ? <LiveModuleSlot><InteractiveModuleFrame html={attrs.html} code={attrs.code} format={attrs.format} title={attrs.title} state={attrs.state}
            texts={attrs.texts} textEditing={editable && textEditing} onTextsChange={editable ? texts => updateAttributes({ texts }) : undefined}
            onFinishTextEditing={() => setTextEditing(false)}
            onStateChange={editable ? state => updateAttributes({ state }) : undefined}
            page={rel} topic={topic} moduleId={attrs.id ?? null} permissions={permissions} readOnly={!editable} onOpenPage={onOpenPage} /></LiveModuleSlot>
          : <div className="rounded-lg border border-dashed border-border px-4 py-8 text-ui text-muted-foreground">{t('module.empty')}</div>}
      </ModuleFrame>
    </NodeViewWrapper>
  );
}
