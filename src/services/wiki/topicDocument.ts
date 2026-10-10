/** Markdown 只用于旧主题迁移和索引；原生编辑直接使用 doc。 */
import { getSchema, type JSONContent } from '@tiptap/react';
import { splitFrontmatter } from './frontmatter';
import { markdownToDoc, wikiMarkdownExtensions } from './markdownRoundtrip';
import { parseNativeTopic, type NativeTopicDocument } from './nativeTopic';
import { validateModuleAttrs } from './interactiveModule';
import i18n from '@/i18n';

let schema: ReturnType<typeof getSchema> | undefined;
function topicSchema() {
  return schema ??= getSchema(wikiMarkdownExtensions);
}

export function migrateTopicMarkdown(text: string): NativeTopicDocument {
  const native = parseNativeTopic(text);
  if (native) return native;
  const { body } = splitFrontmatter(text);
  const doc = markdownToDoc(body);
  return {
    format: 'reading-topic', version: 1,
    head: text.slice(0, text.length - body.length),
    doc: topicSchema().nodeFromJSON({ ...doc, content: doc.content?.length ? doc.content : [{ type: 'paragraph' }] }).toJSON(),
  };
}

/** 未知节点/属性不能被编辑器静默丢弃后自动保存。 */
export function validateTopicDoc(doc: JSONContent): void {
  const schema = topicSchema();
  const check = (node: JSONContent) => {
    const spec = schema.nodes[node.type ?? ''];
    if (!spec) throw new Error(i18n.t('page:topicDoc.unsupportedNode', { type: node.type }));
    if (node.type === 'interactiveModule') validateModuleAttrs(node.attrs ?? {});
    for (const key of Object.keys(node.attrs ?? {})) {
      if (!(key in (spec.spec.attrs ?? {}))) throw new Error(i18n.t('page:topicDoc.unsupportedAttr', { key }));
    }
    for (const mark of node.marks ?? []) {
      const markSpec = schema.marks[mark.type];
      if (!markSpec) throw new Error(i18n.t('page:topicDoc.unsupportedMark', { type: mark.type }));
      for (const key of Object.keys(mark.attrs ?? {})) {
        if (!(key in (markSpec.spec.attrs ?? {}))) throw new Error(i18n.t('page:topicDoc.unsupportedMarkAttr', { key }));
      }
    }
    node.content?.forEach(check);
  };
  check(doc);
  schema.nodeFromJSON(doc).check();
}
