/**
 * PhotoModuleNodeView — 照片模块节点（photoModule）在编辑器里的 NodeView：属性交给 PhotoModuleView 画，
 * 保留标记、「加进来」等改动经 updateAttributes 回节点，由编辑器自己落盘。点来源行开照片集标签。
 */

import { NodeViewWrapper, type NodeViewProps } from '@tiptap/react';
import { photoAttrsOf } from '@/services/wiki/photoModule';
import { PhotoModuleView } from '@/components/photos/PhotoModuleView';
import { useWikiEditorContext } from './wikiEditorContext';

export function PhotoModuleNodeView({ node, editor, selected, updateAttributes }: NodeViewProps) {
  const { onOpenBook } = useWikiEditorContext();
  const attrs = photoAttrsOf(node.attrs);
  return (
    <NodeViewWrapper
      contentEditable={false}
      className={selected ? 'rounded-xl ring-2 ring-foreground/15' : undefined}
    >
      <PhotoModuleView
        attrs={attrs}
        readOnly={!editor.isEditable}
        onChange={next => updateAttributes({ ...next })}
        onOpenAlbum={onOpenBook ? bookId => onOpenBook(bookId) : undefined}
      />
    </NodeViewWrapper>
  );
}
