/**
 * mockProjects.ts — B-1（BEV-175）三栏工作区外壳的本地 mock 数据
 *
 * ⚠️ MOCK — B-2 替换边界
 * 本文件全部是写死的演示数据，用于把"学习工作区"外壳的全部状态（独立书 / 项目 /
 * 空项目 × 读书页 / 看全景）在没有真实项目数据模型的情况下跑起来。
 * B-2 接入 A（BEV-157）的真实 projects / project 锚点 / 引用模型后，
 * 这里的 mock 会被真实数据源整体替换；workspaceMockStore 的 selector/action 签名保持不变。
 */

export interface MockBook {
  id: string;
  title: string;
  author: string;
  /** 封面缩略色（Tailwind 渐变 class） */
  cover: string;
  /** 封面占位文字 */
  short: string;
  topic: string;
}

export interface MockTopic {
  name: string;
  /** 主题点颜色 */
  color: string;
  source: 'ai' | 'user';
}

export interface MockProject {
  id: string;
  name: string;
  kind: 'research' | 'empty';
  /** 研究型项目的来源书 id（引用 MOCK_BOOKS）；空项目为空数组 */
  sourceBookIds: string[];
  /** 研究型项目挂靠的主题名；空项目为 null */
  topicName: string | null;
  /** 空项目的发散节点统计（mock） */
  grounded?: number;
  ungrounded?: number;
}

export const MOCK_BOOKS: MockBook[] = [
  { id: 'busybrain',   title: 'The Busy Brain Cure', author: 'Romie Mushtaq',  cover: 'from-indigo-500 to-violet-600', short: 'Busy\nBrain',  topic: '注意力与睡眠' },
  { id: 'stolenfocus', title: '偷走专注力',          author: 'Johann Hari',     cover: 'from-rose-400 to-rose-600',      short: '偷走\n专注力', topic: '注意力与睡眠' },
  { id: 'whysleep',    title: '我们为什么要睡觉',     author: 'Matthew Walker',  cover: 'from-sky-500 to-blue-600',       short: '为何\n睡觉',   topic: '注意力与睡眠' },
  { id: 'deepwork',    title: '深度工作',            author: 'Cal Newport',     cover: 'from-emerald-500 to-teal-600',   short: '深度\n工作',   topic: '注意力与睡眠' },
  { id: 'thinking',    title: '思考，快与慢',         author: '卡尼曼',          cover: 'from-amber-500 to-orange-600',   short: '快与\n慢',     topic: '认知与决策' },
];

export const MOCK_TOPICS: MockTopic[] = [
  { name: '注意力与睡眠', color: '#0e9f6e', source: 'ai' },
  { name: '认知与决策',   color: '#7c5cf0', source: 'ai' },
  { name: '习惯养成',     color: '#d97706', source: 'ai' },
];

export const MOCK_PROJECTS: MockProject[] = [
  {
    id: 'proj-attn-sleep',
    name: '注意力与睡眠',
    kind: 'research',
    sourceBookIds: ['busybrain', 'stolenfocus', 'whysleep', 'deepwork'],
    topicName: '注意力与睡眠',
  },
];

export function mockBook(id: string): MockBook | undefined {
  return MOCK_BOOKS.find(b => b.id === id);
}

/** 同主题的书（独立书态书籍切换器用） */
export function mockBooksByTopic(topic: string): MockBook[] {
  return MOCK_BOOKS.filter(b => b.topic === topic);
}
