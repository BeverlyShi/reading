import { describe, it, expect, beforeEach } from 'vitest';
import { useWorkspaceMockStore } from '@/stores/workspaceMockStore';
import { MOCK_PROJECTS } from '@/data/mockProjects';

function reset() {
  useWorkspaceMockStore.setState({
    mode: 'proj',
    view: 'pano',
    origin: 'projects',
    currentProjectId: null,
    currentBookId: null,
    currentTopicName: '',
    projects: [...MOCK_PROJECTS],
  });
}

describe('workspaceMockStore', () => {
  beforeEach(reset);

  it('promoteTopicToProject 新建研究型项目并进入看全景', () => {
    const before = useWorkspaceMockStore.getState().projects.filter(p => p.kind === 'research').length;
    const name = useWorkspaceMockStore.getState().promoteTopicToProject('认知与决策');
    const s = useWorkspaceMockStore.getState();
    expect(name).toBe('认知与决策');
    expect(s.projects.filter(p => p.kind === 'research').length).toBe(before + 1);
    expect(s.mode).toBe('proj');
    expect(s.view).toBe('pano');
    expect(s.currentTopicName).toBe('认知与决策');
  });

  it('promoteTopicToProject 对已升级主题幂等（一主题一项目）', () => {
    const before = useWorkspaceMockStore.getState().projects.filter(p => p.kind === 'research').length;
    useWorkspaceMockStore.getState().promoteTopicToProject('注意力与睡眠'); // MOCK_PROJECTS 已有
    const s = useWorkspaceMockStore.getState();
    expect(s.projects.filter(p => p.kind === 'research').length).toBe(before); // 不重复创建
    expect(s.currentProjectId).toBe('proj-attn-sleep');
  });

  it('openIndependentBook 进入独立书读书页并带主题', () => {
    useWorkspaceMockStore.getState().openIndependentBook('busybrain');
    const s = useWorkspaceMockStore.getState();
    expect(s.mode).toBe('book');
    expect(s.view).toBe('read');
    expect(s.currentBookId).toBe('busybrain');
    expect(s.currentTopicName).toBe('注意力与睡眠');
    expect(s.origin).toBe('bookshelf');
  });

  it('switchBook 切到指定来源并回到读书页', () => {
    useWorkspaceMockStore.getState().enterProject('proj-attn-sleep');
    useWorkspaceMockStore.getState().switchBook('whysleep');
    const s = useWorkspaceMockStore.getState();
    expect(s.currentBookId).toBe('whysleep');
    expect(s.view).toBe('read');
  });

  it('createEmptyProject 新建空项目并进入空白工作区', () => {
    const name = useWorkspaceMockStore.getState().createEmptyProject('大语言模型');
    const s = useWorkspaceMockStore.getState();
    expect(name).toBe('大语言模型');
    expect(s.mode).toBe('blank');
    expect(s.view).toBe('pano');
    expect(s.projects.some(p => p.kind === 'empty' && p.name === '大语言模型')).toBe(true);
  });

  it('enterProject 默认进看全景，currentBook 取第一个来源', () => {
    useWorkspaceMockStore.getState().enterProject('proj-attn-sleep');
    const s = useWorkspaceMockStore.getState();
    expect(s.mode).toBe('proj');
    expect(s.view).toBe('pano');
    expect(s.currentBookId).toBe('busybrain'); // sourceBookIds[0]
  });
});
