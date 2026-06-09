/**
 * workspaceMockStore.ts — B-1（BEV-175）三栏工作区外壳的本地 mock 状态
 *
 * ⚠️ MOCK — B-2 替换边界
 * 这里用纯前端状态驱动"学习工作区"外壳的全部状态（独立书 / 项目 / 空项目 × 读书页 / 看全景），
 * 不接真实数据库。B-2 接入 A（BEV-157）真实 projects / 引用模型后，
 * **只替换本 store 内部实现与下面几个 selector/action 的数据来源，签名保持不变**：
 *   selector: useWorkspaceBreadcrumb / useBookSwitcherOptions / useWorkspaceLayout / useProjectList
 *   action:   openIndependentBook / enterProject / enterBlankProject / createEmptyProject /
 *             promoteTopicToProject / switchBook / setView / focusBook
 */

import { create } from 'zustand';
import {
  MOCK_PROJECTS,
  MOCK_BOOKS,
  mockBook,
  mockBooksByTopic,
  type MockBook,
  type MockProject,
} from '@/data/mockProjects';

export type WorkspaceMode = 'book' | 'proj' | 'blank';
export type WorkspaceView = 'read' | 'pano';
export type WorkspaceOrigin = 'projects' | 'bookshelf';

export interface BreadcrumbState {
  /** topic-book = 主题·《书》 | project-book = 项目名›《书》▾ | project = 项目名 */
  kind: 'topic-book' | 'project-book' | 'project';
  topicName: string;
  projectName: string;
  bookTitle: string;
  /** 书名是否可点开切换器（候选 > 1） */
  canSwitch: boolean;
}

interface WorkspaceMockStore {
  mode: WorkspaceMode;
  view: WorkspaceView;
  origin: WorkspaceOrigin;
  currentProjectId: string | null;
  currentBookId: string | null;
  /** 独立书态的主题名（项目态从项目推导） */
  currentTopicName: string;
  projects: MockProject[];

  // actions
  openIndependentBook: (bookId: string) => void;
  enterProject: (id: string) => void;
  enterBlankProject: (id: string) => void;
  createEmptyProject: (name: string) => string;
  /** 主题升级成研究型项目（"一主题一项目"：已存在则直接进入）。返回项目名供 toast。 */
  promoteTopicToProject: (topicName: string) => string;
  switchBook: (bookId: string) => void;
  focusBook: (bookId: string) => void;
  setView: (v: WorkspaceView) => void;
}

let emptySeq = 1;

export const useWorkspaceMockStore = create<WorkspaceMockStore>((set, get) => ({
  mode: 'proj',
  view: 'pano',
  origin: 'projects',
  currentProjectId: null,
  currentBookId: null,
  currentTopicName: '',
  projects: [...MOCK_PROJECTS],

  openIndependentBook: (bookId) => {
    const b = mockBook(bookId);
    set({
      mode: 'book',
      view: 'read',
      origin: 'bookshelf',
      currentProjectId: null,
      currentBookId: bookId,
      currentTopicName: b?.topic ?? '',
    });
  },

  enterProject: (id) => {
    const p = get().projects.find(x => x.id === id);
    if (!p) return;
    set({
      mode: 'proj',
      view: 'pano',
      origin: 'projects',
      currentProjectId: id,
      currentBookId: p.sourceBookIds[0] ?? null,
      currentTopicName: p.topicName ?? '',
    });
  },

  enterBlankProject: (id) => {
    set({
      mode: 'blank',
      view: 'pano',
      origin: 'projects',
      currentProjectId: id,
      currentBookId: null,
      currentTopicName: '',
    });
  },

  createEmptyProject: (name) => {
    const id = `empty-${emptySeq++}`;
    const proj: MockProject = {
      id,
      name: name.trim() || '未命名研究',
      kind: 'empty',
      sourceBookIds: [],
      topicName: null,
      grounded: 0,
      ungrounded: 0,
    };
    set(s => ({ projects: [...s.projects, proj] }));
    get().enterBlankProject(id);
    return proj.name;
  },

  promoteTopicToProject: (topicName) => {
    const existing = get().projects.find(p => p.kind === 'research' && p.topicName === topicName);
    if (existing) {
      get().enterProject(existing.id);
      return existing.name;
    }
    const id = `proj-${topicName}`;
    const proj: MockProject = {
      id,
      name: topicName,
      kind: 'research',
      sourceBookIds: mockBooksByTopic(topicName).map(b => b.id),
      topicName,
    };
    set(s => ({ projects: [...s.projects, proj] }));
    get().enterProject(id);
    return proj.name;
  },

  switchBook: (bookId) => set({ currentBookId: bookId, view: 'read' }),
  focusBook: (bookId) => set({ currentBookId: bookId, view: 'read' }),
  setView: (v) => set({ view: v }),
}));

// ── selectors（B-2 替换边界）─────────────────────────────────────────────────

/** 当前在读的 mock 书 */
export function useCurrentMockBook(): MockBook | null {
  const id = useWorkspaceMockStore(s => s.currentBookId);
  return id ? mockBook(id) ?? null : null;
}

/** 顶栏面包屑三态 */
export function useWorkspaceBreadcrumb(): BreadcrumbState {
  const mode = useWorkspaceMockStore(s => s.mode);
  const view = useWorkspaceMockStore(s => s.view);
  const currentBookId = useWorkspaceMockStore(s => s.currentBookId);
  const currentTopicName = useWorkspaceMockStore(s => s.currentTopicName);
  const currentProjectId = useWorkspaceMockStore(s => s.currentProjectId);
  const projects = useWorkspaceMockStore(s => s.projects);

  const project = projects.find(p => p.id === currentProjectId) ?? null;
  const book = currentBookId ? mockBook(currentBookId) : undefined;
  const projectName = project?.name ?? '';
  const bookTitle = book?.title ?? '';

  if (mode === 'book') {
    const canSwitch = mockBooksByTopic(currentTopicName).length > 1;
    return { kind: 'topic-book', topicName: currentTopicName, projectName, bookTitle, canSwitch };
  }
  if (mode === 'proj' && view === 'read') {
    const canSwitch = (project?.sourceBookIds.length ?? 0) > 1;
    return { kind: 'project-book', topicName: currentTopicName, projectName, bookTitle, canSwitch };
  }
  // proj/pano 或 blank → 只显示项目名
  return { kind: 'project', topicName: currentTopicName, projectName, bookTitle, canSwitch: false };
}

/** 书籍切换器候选：独立书=同主题；项目=项目来源 */
export function useBookSwitcherOptions(): MockBook[] {
  const mode = useWorkspaceMockStore(s => s.mode);
  const currentTopicName = useWorkspaceMockStore(s => s.currentTopicName);
  const currentProjectId = useWorkspaceMockStore(s => s.currentProjectId);
  const projects = useWorkspaceMockStore(s => s.projects);

  if (mode === 'book') return mockBooksByTopic(currentTopicName);
  const project = projects.find(p => p.id === currentProjectId);
  return (project?.sourceBookIds ?? []).map(id => mockBook(id)).filter((b): b is MockBook => !!b);
}

/** 当前布局：mode + view（驱动读书页↔看全景折叠） */
export function useWorkspaceLayout(): { mode: WorkspaceMode; view: WorkspaceView } {
  const mode = useWorkspaceMockStore(s => s.mode);
  const view = useWorkspaceMockStore(s => s.view);
  return { mode, view };
}

/** 项目列表：研究型 + 空项目 */
export function useProjectList(): { research: MockProject[]; empty: MockProject[] } {
  const projects = useWorkspaceMockStore(s => s.projects);
  return {
    research: projects.filter(p => p.kind === 'research'),
    empty: projects.filter(p => p.kind === 'empty'),
  };
}

/** 提供给非组件代码的纯函数版（如初始化） */
export { MOCK_BOOKS };
