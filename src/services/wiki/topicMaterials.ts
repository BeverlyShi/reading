import i18n from '@/i18n';

/** 主题内部的资料组织；不会移动或删除资料文件。 */
export interface TopicMaterialFolder {
  id: string;
  name: string;
  parentId: string | null;
}

export interface TopicMaterials {
  folders: TopicMaterialFolder[];
  placements: Record<string, string | null>;
}

export const EMPTY_TOPIC_MATERIALS: TopicMaterials = { folders: [], placements: {} };

export function validateTopicMaterials(value: TopicMaterials): void {
  if (!value || !Array.isArray(value.folders) || !value.placements || typeof value.placements !== 'object' || Array.isArray(value.placements)) {
    throw new Error(i18n.t('page:materials.invalidFolders'));
  }
  const ids = new Set<string>();
  for (const folder of value.folders) {
    if (!folder || typeof folder.id !== 'string' || !folder.id || ids.has(folder.id)
      || typeof folder.name !== 'string' || !folder.name.trim()
      || (folder.parentId !== null && typeof folder.parentId !== 'string')) {
      throw new Error(i18n.t('page:materials.invalidFolders'));
    }
    ids.add(folder.id);
  }
  const parents = new Map(value.folders.map(folder => [folder.id, folder.parentId]));
  for (const folder of value.folders) {
    const visited = new Set([folder.id]);
    let parentId = folder.parentId;
    while (parentId !== null) {
      if (!parents.has(parentId)) throw new Error(i18n.t('page:materials.targetMissing'));
      if (visited.has(parentId)) throw new Error(i18n.t('page:materials.cyclicMove'));
      visited.add(parentId);
      parentId = parents.get(parentId)!;
    }
  }
  if (Object.values(value.placements).some(id => id !== null && (typeof id !== 'string' || !ids.has(id)))) {
    throw new Error(i18n.t('page:materials.sourceFolderMissing'));
  }
}

/** 文件夹最多两层（界面限制：二级文件夹里不再新建、也不许移成第三层；存量数据不校验、不迁移） */
export const MAX_FOLDER_DEPTH = 2;

/** 文件夹在第几层：根目录（null）是 0，根下一层是 1。父链断了或成环就按已走到的层数算 */
export function folderDepth(materials: TopicMaterials, folderId: string | null): number {
  const parents = new Map(materials.folders.map(folder => [folder.id, folder.parentId]));
  const seen = new Set<string>();
  let depth = 0;
  for (let id = folderId; id !== null && parents.has(id) && !seen.has(id); id = parents.get(id)!) {
    seen.add(id);
    depth++;
  }
  return depth;
}

/** 文件夹下面还挂着几层子文件夹：没有子文件夹是 0 */
function subfolderHeight(materials: TopicMaterials, folderId: string, seen = new Set<string>()): number {
  if (seen.has(folderId)) return 0;
  seen.add(folderId);
  const children = materials.folders.filter(folder => folder.parentId === folderId);
  return children.length === 0 ? 0 : 1 + Math.max(...children.map(child => subfolderHeight(materials, child.id, seen)));
}

/** 把文件夹（新建时 folderId 传 null）放到 parentId 下面会不会超过两层 */
export function exceedsFolderDepth(materials: TopicMaterials, folderId: string | null, parentId: string | null): boolean {
  const height = folderId === null ? 0 : subfolderHeight(materials, folderId);
  return folderDepth(materials, parentId) + 1 + height > MAX_FOLDER_DEPTH;
}

export function saveMaterialFolder(materials: TopicMaterials, folder: TopicMaterialFolder): TopicMaterials {
  const name = folder.name.trim();
  if (!name) throw new Error(i18n.t('page:materials.nameRequired'));
  if (materials.folders.some(item => item.id !== folder.id && item.parentId === folder.parentId && item.name === name)) {
    throw new Error(i18n.t('page:materials.duplicateName'));
  }
  const updated = { ...folder, name };
  const next = { ...materials, folders: materials.folders.some(item => item.id === folder.id)
    ? materials.folders.map(item => item.id === folder.id ? updated : item) : [...materials.folders, updated] };
  validateTopicMaterials(next);
  return next;
}

export function moveTopicMaterials(materials: TopicMaterials, keys: string[], folderId: string | null): TopicMaterials {
  if (folderId !== null && !materials.folders.some(folder => folder.id === folderId)) throw new Error(i18n.t('page:materials.targetMissing'));
  const placements = { ...materials.placements };
  for (const key of keys) {
    placements[key] = folderId;
  }
  return { ...materials, placements };
}

export function deleteMaterialFolder(materials: TopicMaterials, folderId: string): TopicMaterials {
  const folder = materials.folders.find(item => item.id === folderId);
  if (!folder) return materials;
  const placements = { ...materials.placements };
  for (const [key, id] of Object.entries(placements)) {
    if (id !== folderId) continue;
    placements[key] = folder.parentId;
  }
  return {
    folders: materials.folders.filter(item => item.id !== folderId)
      .map(item => item.parentId === folderId ? { ...item, parentId: folder.parentId } : item),
    placements,
  };
}
