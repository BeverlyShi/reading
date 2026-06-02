import { useEffect } from 'react';
import { useKnowledgeGraphStore } from '@/stores/knowledgeGraphStore';
import { knowledgeGraphService } from '@/services/knowledgeGraphService';
import { TopicSidebar } from '@/components/KnowledgeGraph/TopicSidebar';
import { GraphCanvas } from '@/components/KnowledgeGraph/GraphCanvas';
import { NodeDetailPanel } from '@/components/KnowledgeGraph/NodeDetailPanel';

export function KnowledgeGraphPage() {
  const {
    topics,
    selectedTopicId,
    nodes,
    relations,
    selectedNodeId,
    isLoadingTopics,
    isLoadingNodes,
    setTopics,
    setSelectedTopicId,
    setNodes,
    setRelations,
    setSelectedNodeId,
    setIsLoadingTopics,
    setIsLoadingNodes,
  } = useKnowledgeGraphStore();

  useEffect(() => {
    setIsLoadingTopics(true);
    knowledgeGraphService
      .getTopics()
      .then(setTopics)
      .catch(console.error)
      .finally(() => setIsLoadingTopics(false));
  }, []);

  useEffect(() => {
    if (!selectedTopicId) return;
    setIsLoadingNodes(true);
    Promise.all([
      knowledgeGraphService.getNodesForTopic(selectedTopicId),
      knowledgeGraphService.getRelationsForTopic(selectedTopicId),
    ])
      .then(([n, r]) => { setNodes(n); setRelations(r); })
      .catch(console.error)
      .finally(() => setIsLoadingNodes(false));
  }, [selectedTopicId]);

  const selectedNode = nodes.find((n) => n.id === selectedNodeId) ?? null;

  return (
    <div className="flex h-full overflow-hidden bg-white dark:bg-background">
      <TopicSidebar
        topics={topics}
        selectedTopicId={selectedTopicId}
        isLoading={isLoadingTopics}
        onSelectTopic={setSelectedTopicId}
      />
      <GraphCanvas
        selectedTopicId={selectedTopicId}
        nodes={nodes}
        relations={relations}
        selectedNodeId={selectedNodeId}
        isLoading={isLoadingNodes}
        onSelectNode={setSelectedNodeId}
      />
      <NodeDetailPanel
        selectedNode={selectedNode}
        nodes={nodes}
        relations={relations}
        onClose={() => setSelectedNodeId(null)}
      />
    </div>
  );
}
