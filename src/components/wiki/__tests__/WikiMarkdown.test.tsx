import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';

// 图片走 Rust 读盘，测试里换成内存桩；wiki 根同样喂桩值（store 会去碰 Tauri 命令）
const readImage = vi.hoisted(() => vi.fn());
vi.mock('@/services/wiki/wikiService', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/wiki/wikiService')>()),
  readImage,
}));
vi.mock('@/stores/wikiStore', () => ({
  useWikiStore: (sel: (s: { root: string | null }) => unknown) => sel({ root: '/wiki' }),
}));

const { WikiMarkdown } = await import('@/components/wiki/WikiMarkdown');

const render1 = (body: string, rel = 'questions/问题.md') =>
  render(<WikiMarkdown body={body} names={new Map()} rel={rel} onOpenPage={vi.fn()} />);

describe('WikiMarkdown 富渲染', () => {
  beforeEach(() => {
    readImage.mockReset();
    readImage.mockResolvedValue('data:image/png;base64,AAA');
  });

  // ── 公式 ────────────────────────────────────────────────────────────────
  it('行内与块级公式都渲染成 katex 节点', () => {
    const { container } = render1('行内 $E=mc^2$ 与\n\n$$\n\\frac{a}{b}\n$$\n');
    expect(container.querySelectorAll('.katex').length).toBeGreaterThanOrEqual(2);
    expect(container.querySelector('.katex-display')).toBeTruthy();
    // 定界符本身不该留在正文里
    expect(container.textContent).not.toContain('$E=mc^2$');
  });

  // ── 容器块 ──────────────────────────────────────────────────────────────
  it('四种容器块各自出对应的块，grid 按 cols 给列', () => {
    const { container } = render1([
      '::::grid{cols=3}',
      ':::card',
      '卡片内容',
      ':::',
      ':::note',
      '提示内容',
      ':::',
      '::::',
      '',
      ':::excerpt',
      '摘录内容',
      ':::',
    ].join('\n'));

    const grid = container.querySelector('.grid')!;
    expect(grid).toBeTruthy();
    expect(grid.className).toContain('sm:grid-cols-3');
    // 嵌套：卡片与提示块都在 grid 里
    expect(grid.querySelectorAll('div').length).toBe(2);
    expect(screen.getByText('卡片内容')).toBeTruthy();
    expect(screen.getByText('提示内容')).toBeTruthy();
    expect(screen.getByText('摘录内容')).toBeTruthy();
    expect(container.querySelector('.italic')).toBeTruthy();
  });

  it('grid 的 cols 缺省 2 列，越界值收进 1–4', () => {
    expect(render1('::::grid\n:::card\nx\n:::\n::::').container.querySelector('.grid')!.className)
      .toContain('sm:grid-cols-2');
    expect(render1('::::grid{cols=9}\n:::card\nx\n:::\n::::').container.querySelector('.grid')!.className)
      .toContain('sm:grid-cols-4');
    expect(render1('::::grid{cols=abc}\n:::card\nx\n:::\n::::').container.querySelector('.grid')!.className)
      .toContain('sm:grid-cols-2');
  });

  it('未知名字的容器块按普通内容渲染，不报错也不丢内容', () => {
    render1(':::unknown-block{foo=1}\n里面的内容\n:::');
    expect(screen.getByText('里面的内容')).toBeTruthy();
  });

  it('正文里普通的 `:word` 不被指令语法吃掉', () => {
    const { container } = render1('提示：见 :note 一节，也别吃掉 ::leaf 这行。');
    expect(container.textContent).toContain(':note');
    expect(container.textContent).toContain('::leaf');
    expect(container.querySelector('[data-wiki-block]')).toBeNull();
  });

  // ── 图片 ────────────────────────────────────────────────────────────────
  it('相对路径图片按当前页目录解析，转成 data URL', async () => {
    render1('![图](../assets/a.png)', 'questions/问题.md');
    await waitFor(() => expect(readImage).toHaveBeenCalledWith('/wiki', 'assets/a.png'));
    await waitFor(() => {
      expect(screen.getByAltText('图').getAttribute('src')).toBe('data:image/png;base64,AAA');
    });
  });

  it('http 图片原样交给浏览器，不走读盘', () => {
    render1('![远](https://example.com/a.png)');
    expect(screen.getByAltText('远').getAttribute('src')).toBe('https://example.com/a.png');
    expect(readImage).not.toHaveBeenCalled();
  });

  it('读盘失败出占位，不影响其余正文', async () => {
    readImage.mockRejectedValue(new Error('nope'));
    render1('![缺图](assets/missing.png)\n\n后面的段落');
    await waitFor(() => expect(screen.getByText(/图片无法显示/)).toBeTruthy());
    expect(screen.getByText('后面的段落')).toBeTruthy();
  });

  // ── 摘录条目的段尾角标 ──────────────────────────────────────────────────
  it('只读渲染里书角标也是角标：不裸露 `[[book:…]]`，点了连位置一起给', () => {
    const onOpenBook = vi.fn();
    const { container } = render(
      <WikiMarkdown
        body={'原文一段 [[book:b1?pos=para%3A3]] ^k3f9a2'}
        names={new Map()} rel="excerpts/某本书.md" onOpenPage={vi.fn()} onOpenBook={onOpenBook}
      />,
    );
    expect(container.textContent).not.toContain('[[book:');
    expect(container.textContent).not.toContain('^k3f9a2');
    const mark = screen.getByLabelText('原文 · 跳到原文位置');
    expect(mark.tagName).toBe('SUP');
    mark.click();
    expect(onOpenBook).toHaveBeenCalledExactlyOnceWith('b1', { position: 'para:3' });
  });

  it('带别名的书链接仍是普通链接文字', () => {
    const onOpenBook = vi.fn();
    render(
      <WikiMarkdown body="[[book:b1|某本书]]" names={new Map()} onOpenPage={vi.fn()} onOpenBook={onOpenBook} />,
    );
    screen.getByText('某本书').click();
    expect(onOpenBook).toHaveBeenCalledExactlyOnceWith('b1');
  });

  // ── 自定义模块 ──────────────────────────────────────────────────────────
  it('reading-module 代码块不露源码，画成「自定义模块：标题」小卡；取不到标题只写「自定义模块」', () => {
    const { container } = render1([
      '```reading-module {"version":1,"title":"时间线","format":"react","layout":"block","width":100}',
      'export default function SecretSource() {}',
      '```',
      '',
      '```reading-module {"a":',
      'x',
      '```',
    ].join('\n'));
    expect(container.textContent).not.toContain('SecretSource');
    expect(container.querySelector('pre')).toBeNull();
    expect(screen.getByText('自定义模块：时间线')).toBeTruthy();
    expect(screen.getByText('自定义模块')).toBeTruthy();
  });

  it('普通代码块照旧显示源码', () => {
    const { container } = render1('```js\nconst a = 1;\n```');
    expect(container.querySelector('pre')?.textContent).toContain('const a = 1;');
  });
});
