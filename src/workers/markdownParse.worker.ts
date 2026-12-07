/** 后台解析线程：大页面的 markdown → 编辑器文档在这里做，界面线程同时挂编辑器（见 components/wiki/initialEditorDoc） */
import { parseEditorDoc } from '../services/wiki/editorDocParse';

export interface ParseRequest { id: number; body: string; pageTitle: string | null }
export type ParseResponse = { id: number; doc: unknown } | { id: number; error: string };

self.onmessage = (event: MessageEvent<ParseRequest>) => {
  const { id, body, pageTitle } = event.data;
  let response: ParseResponse;
  try {
    response = { id, doc: parseEditorDoc(body, pageTitle) };
  } catch (error) {
    response = { id, error: error instanceof Error ? error.message : String(error) };
  }
  self.postMessage(response);
};
