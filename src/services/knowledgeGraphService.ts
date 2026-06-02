import { getDb } from './db';

export interface Topic {
  id: string;
  name: string;
  summary: string | null;
  node_count: number;
}

export interface KgNode {
  id: string;
  topic_id: string;
  name: string;
  type: 'concept' | 'claim' | 'evidence' | 'action' | 'theme';
  summary: string;
  is_confirmed: number;
  is_deleted: number;
}

export interface KgRelation {
  id: string;
  topic_id: string;
  from_node_id: string;
  to_node_id: string;
  type: 'contains' | 'supports' | 'similar' | 'tension' | 'applies_to';
  explanation: string;
}

export interface KgNodeSource {
  node_id: string;
  book_id: string;
  book_title: string;
}

export const knowledgeGraphService = {
  async getTopics(): Promise<Topic[]> {
    const db = await getDb();
    return db.select<Topic[]>(`
      SELECT t.id, t.name, t.summary,
             COUNT(n.id) as node_count
      FROM topics t
      LEFT JOIN kg_nodes n ON n.topic_id = t.id AND n.is_deleted = 0
      GROUP BY t.id
      ORDER BY t.created_at DESC
    `);
  },

  async getNodesForTopic(topicId: string): Promise<KgNode[]> {
    const db = await getDb();
    return db.select<KgNode[]>(
      `SELECT id, topic_id, name, type, summary, is_confirmed, is_deleted
       FROM kg_nodes
       WHERE topic_id = ? AND is_deleted = 0
       ORDER BY created_at ASC`,
      [topicId],
    );
  },

  async getRelationsForTopic(topicId: string): Promise<KgRelation[]> {
    const db = await getDb();
    return db.select<KgRelation[]>(
      `SELECT id, topic_id, from_node_id, to_node_id, type, explanation
       FROM kg_relations
       WHERE topic_id = ? AND is_deleted = 0`,
      [topicId],
    );
  },

  async getSourcesForNode(nodeId: string): Promise<KgNodeSource[]> {
    const db = await getDb();
    return db.select<KgNodeSource[]>(
      `SELECT ns.node_id, ns.book_id, b.title as book_title
       FROM kg_node_sources ns
       JOIN books b ON b.id = ns.book_id
       WHERE ns.node_id = ?`,
      [nodeId],
    );
  },
};
