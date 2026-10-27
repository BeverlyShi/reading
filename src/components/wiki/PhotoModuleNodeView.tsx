/**
 * PhotoModuleNodeView — 照片模块节点（photoModule）在编辑器里的 NodeView：属性交给 PhotoModuleView 画，
 * 保留标记、「加进来」等改动经 updateAttributes 回节点，由编辑器自己落盘。点来源行开照片集标签。
 */

import { NodeViewWrapper, type NodeViewProps } from '@tiptap/react';
import { toast } from 'sonner';
import { useTranslation } from 'react-i18next';
import { photoAttrsOf } from '@/services/wiki/photoModule';
import { usePhotoStore } from '@/stores/photoStore';
import { PhotoModuleView } from '@/components/photos/PhotoModuleView';
import { useWikiEditorContext } from './wikiEditorContext';

export function PhotoModuleNodeView({ node, editor, selected, updateAttributes }: NodeViewProps) {
  const { onOpenBook } = useWikiEditorContext();
  const { t } = useTranslation('photos');
  const attrs = photoAttrsOf(node.attrs);
  // 「删除不保留的」：删的是照片集里的原图（同照片集页面的删除），删完把它们从模块里摘掉，免得留一排「照片已删除」占位格
  const dropUnkept = async (photoIds: string[]) => {
    try {
      await usePhotoStore.getState().deletePhotos({ albumId: attrs.album, photoIds, videoBookIds: [] });
      const gone = new Set(photoIds);
      const next = {
        ...attrs,
        photos: attrs.photos.filter(id => !gone.has(id)),
        keep: attrs.keep.filter(id => !gone.has(id)),
        groups: attrs.groups?.map(group => ({ ...group, photos: group.photos.filter(id => !gone.has(id)) })) ?? null,
      };
      updateAttributes({ ...next });
      toast(t('delete.donePhotos', { count: photoIds.length }));
    } catch {
      toast.error(t('delete.failed'));
    }
  };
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
        onDropUnkept={editor.isEditable ? ids => void dropUnkept(ids) : undefined}
      />
    </NodeViewWrapper>
  );
}
