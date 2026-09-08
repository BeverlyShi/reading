/** Markdown 只用于旧主题迁移、索引与导出；原生编辑直接使用 doc。 */
import { getSchema, type JSONContent } from '@tiptap/react';
import { splitFrontmatter } from './frontmatter';
import { docToMarkdown, markdownToDoc, wikiMarkdownExtensions } from './markdownRoundtrip';
import { parseNativeTopic, type NativeTopicDocument } from './nativeTopic';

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

/** 只读投影，绝不作为原生文档保存的中间格式。 */
export function topicMarkdown(text: string): string {
  const native = parseNativeTopic(text);
  if (!native) return text;
  const body = docToMarkdown(native.doc);
  const separator = native.head && body ? (native.head.endsWith('\n') ? '\n' : '\n\n') : '';
  return native.head + separator + body;
}

/** 未知节点/属性不能被编辑器静默丢弃后自动保存。 */
export function validateTopicDoc(doc: JSONContent): void {
  const schema = topicSchema();
  const check = (node: JSONContent) => {
    const spec = schema.nodes[node.type ?? ''];
    if (!spec) throw new Error(`主题包含暂不支持的内容类型：${node.type}`);
    for (const key of Object.keys(node.attrs ?? {})) {
      if (!(key in (spec.spec.attrs ?? {}))) throw new Error(`主题包含暂不支持的属性：${key}`);
    }
    for (const mark of node.marks ?? []) {
      const markSpec = schema.marks[mark.type];
      if (!markSpec) throw new Error(`主题包含暂不支持的格式：${mark.type}`);
      for (const key of Object.keys(mark.attrs ?? {})) {
        if (!(key in (markSpec.spec.attrs ?? {}))) throw new Error(`主题包含暂不支持的格式属性：${key}`);
      }
    }
    node.content?.forEach(check);
  };
  check(doc);
  schema.nodeFromJSON(doc).check();
}
