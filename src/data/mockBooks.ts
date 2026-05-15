import { Book } from "@/types/book";

const now = new Date();
const daysAgo = (n: number) => new Date(now.getTime() - n * 86400000);

export const mockBooks: Book[] = [
  {
    id: '1', filePath: '/mock/atomic-habits.epub',
    title: 'Atomic Habits', author: 'James Clear', language: 'en', format: 'epub',
    createdAt: daysAgo(30),
    progress: { progressPercent: 68, currentChapter: 'Chapter 12', lastReadAt: now },
  },
  {
    id: '2', filePath: '/mock/sapiens.epub',
    title: 'Sapiens', author: 'Yuval Noah Harari', language: 'en', format: 'epub',
    createdAt: daysAgo(45),
    progress: { progressPercent: 82, currentChapter: 'Chapter 18', lastReadAt: now },
  },
  {
    id: '3', filePath: '/mock/renlei-jianshi.epub',
    title: '人类简史', author: '尤瓦尔·赫拉利', language: 'zh', format: 'epub',
    createdAt: daysAgo(60),
    progress: { progressPercent: 32, currentChapter: '第五章', lastReadAt: daysAgo(2) },
  },
  {
    id: '4', filePath: '/mock/santi.epub',
    title: '三体', author: '刘慈欣', language: 'zh', format: 'epub',
    createdAt: daysAgo(10),
    progress: { progressPercent: 15, currentChapter: '第三章', lastReadAt: daysAgo(5) },
  },
  {
    id: '5', filePath: '/mock/huozhe.epub',
    title: '活着', author: '余华', language: 'zh', format: 'epub',
    createdAt: daysAgo(90),
    progress: { progressPercent: 100, currentChapter: '尾声', lastReadAt: daysAgo(12) },
  },
  {
    id: '6', filePath: '/mock/norwegian-wood.epub',
    title: '挪威的森林', author: '村上春树', language: 'zh', format: 'epub',
    createdAt: daysAgo(20),
    progress: { progressPercent: 55, currentChapter: '第七章', lastReadAt: daysAgo(8) },
  },
  {
    id: '7', filePath: '/mock/deep-work.epub',
    title: 'Deep Work', author: 'Cal Newport', language: 'en', format: 'epub',
    createdAt: daysAgo(1),
  },
  {
    id: '8', filePath: '/mock/gatsby.epub',
    title: 'The Great Gatsby', author: 'F. Scott Fitzgerald', language: 'en', format: 'epub',
    createdAt: daysAgo(3),
    progress: { progressPercent: 0 },
  },
];
