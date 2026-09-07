import { calculateKnowledgeLayout, type KnowledgeLayoutInput } from '../services/wiki/knowledgeMapLayout';

self.onmessage = (event: MessageEvent<KnowledgeLayoutInput>) => {
  self.postMessage(calculateKnowledgeLayout(event.data));
};
