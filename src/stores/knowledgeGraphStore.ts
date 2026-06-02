import { create } from 'zustand';
import type { Topic, KgNode, KgRelation } from '../services/knowledgeGraphService';

interface KnowledgeGraphState {
  topics: Topic[];
  selectedTopicId: string | null;
  nodes: KgNode[];
  relations: KgRelation[];
  selectedNodeId: string | null;
  isLoadingTopics: boolean;
  isLoadingNodes: boolean;

  setTopics: (topics: Topic[]) => void;
  setSelectedTopicId: (id: string | null) => void;
  setNodes: (nodes: KgNode[]) => void;
  setRelations: (relations: KgRelation[]) => void;
  setSelectedNodeId: (id: string | null) => void;
  setIsLoadingTopics: (v: boolean) => void;
  setIsLoadingNodes: (v: boolean) => void;
}

export const useKnowledgeGraphStore = create<KnowledgeGraphState>((set) => ({
  topics: [],
  selectedTopicId: null,
  nodes: [],
  relations: [],
  selectedNodeId: null,
  isLoadingTopics: false,
  isLoadingNodes: false,

  setTopics: (topics) => set({ topics }),
  setSelectedTopicId: (id) =>
    set({ selectedTopicId: id, selectedNodeId: null, nodes: [], relations: [] }),
  setNodes: (nodes) => set({ nodes }),
  setRelations: (relations) => set({ relations }),
  setSelectedNodeId: (id) => set({ selectedNodeId: id }),
  setIsLoadingTopics: (v) => set({ isLoadingTopics: v }),
  setIsLoadingNodes: (v) => set({ isLoadingNodes: v }),
}));
