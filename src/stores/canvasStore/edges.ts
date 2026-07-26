/** canvasStore/edges.ts — 连线增删改（落库 + 同步内存）。 */
import * as svc from '@/services/canvasService';
import type { CanvasSlice, CanvasStore } from './types';

type EdgesSlice = Pick<CanvasStore, 'addEdge' | 'removeEdge' | 'updateEdgeRelation' | 'updateEdgeHandles'>;

export const createEdgesSlice: CanvasSlice<EdgesSlice> = (set) => ({
  addEdge: async (edge) => {
    await svc.insertEdge(edge);
    set(state => ({ edges: [...state.edges, edge] }));
  },

  removeEdge: async (edgeId) => {
    await svc.deleteEdge(edgeId);
    set(state => ({ edges: state.edges.filter(e => e.id !== edgeId) }));
  },

  updateEdgeRelation: async (edgeId, relationshipType, relationshipLabel) => {
    await svc.updateEdge(edgeId, relationshipType, relationshipLabel);
    set(state => ({
      edges: state.edges.map(e =>
        e.id === edgeId ? { ...e, relationshipType, relationshipLabel } : e),
    }));
  },

  updateEdgeHandles: async (edgeId, sourceHandle, targetHandle) => {
    await svc.updateEdgeHandles(edgeId, sourceHandle, targetHandle);
    set(state => ({
      edges: state.edges.map(e =>
        e.id === edgeId ? { ...e, sourceHandle, targetHandle } : e),
    }));
  },

});
