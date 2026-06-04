import ELK from 'elkjs/lib/elk.bundled.js';
import type { ElkNode } from 'elkjs';

const elk = new ELK();

self.onmessage = async (e: MessageEvent<ElkNode>) => {
  try {
    const result = await elk.layout(e.data);
    self.postMessage({ ok: true, result });
  } catch (err) {
    self.postMessage({ ok: false, error: String(err) });
  }
};
