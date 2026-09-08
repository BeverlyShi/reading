/** 主题内部的资料组织；不会移动或删除资料库文件。 */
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
    throw new Error('主题资料文件夹格式不受支持');
  }
  const ids = new Set<string>();
  for (const folder of value.folders) {
    if (!folder || typeof folder.id !== 'string' || !folder.id || ids.has(folder.id)
      || typeof folder.name !== 'string' || !folder.name.trim()
      || (folder.parentId !== null && typeof folder.parentId !== 'string')) {
      throw new Error('主题资料文件夹格式不受支持');
    }
    ids.add(folder.id);
  }
  const parents = new Map(value.folders.map(folder => [folder.id, folder.parentId]));
  for (const folder of value.folders) {
    const visited = new Set([folder.id]);
    let parentId = folder.parentId;
    while (parentId !== null) {
      if (!parents.has(parentId)) throw new Error('目标文件夹不存在');
      if (visited.has(parentId)) throw new Error('不能将文件夹移入自身或子文件夹');
      visited.add(parentId);
      parentId = parents.get(parentId)!;
    }
  }
  if (Object.values(value.placements).some(id => id !== null && (typeof id !== 'string' || !ids.has(id)))) {
    throw new Error('资料所在文件夹不存在');
  }
}

export function saveMaterialFolder(materials: TopicMaterials, folder: TopicMaterialFolder): TopicMaterials {
  const name = folder.name.trim();
  if (!name) throw new Error('请输入文件夹名称');
  if (materials.folders.some(item => item.id !== folder.id && item.parentId === folder.parentId && item.name === name)) {
    throw new Error('此位置已有同名文件夹');
  }
  const updated = { ...folder, name };
  const next = { ...materials, folders: materials.folders.some(item => item.id === folder.id)
    ? materials.folders.map(item => item.id === folder.id ? updated : item) : [...materials.folders, updated] };
  validateTopicMaterials(next);
  return next;
}

export function moveTopicMaterials(materials: TopicMaterials, keys: string[], folderId: string | null): TopicMaterials {
  if (folderId !== null && !materials.folders.some(folder => folder.id === folderId)) throw new Error('目标文件夹不存在');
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
