import { afterEach, describe, expect, it, vi } from 'vitest';
import { createModuleRuntime, validateModuleHtml } from '../interactiveModuleRuntime';

afterEach(() => vi.unstubAllGlobals());

describe('模块运行环境', () => {
  it('源码保持惰性，由独立启动脚本执行；策略在作者内容之前且释放临时 URL', () => {
    const blobs: { parts: string[]; type: string }[] = [];
    vi.stubGlobal('Blob', class {
      constructor(parts: string[], options: { type: string }) { blobs.push({ parts, type: options.type }); }
    });
    const createObjectURL = vi.fn(() => `blob:test-${blobs.length}`);
    const revokeObjectURL = vi.fn();
    vi.stubGlobal('URL', class extends URL {
      static createObjectURL = createObjectURL;
      static revokeObjectURL = revokeObjectURL;
    });
    const runtime = createModuleRuntime('<meta http-equiv="refresh" content="0;url=https://example.com"><base href="https://example.com"><iframe src="https://example.com"></iframe><h1>正文</h1><script>window.test = 1;</script>', 'session-token', { count: 4 });
    const document = new DOMParser().parseFromString(blobs[blobs.length - 1].parts.join(''), 'text/html');
    expect(document.head.querySelector('meta[http-equiv]')?.getAttribute('content')).toContain("connect-src 'none'");
    expect(document.querySelectorAll('iframe, base')).toHaveLength(0);
    expect(document.querySelectorAll('meta[http-equiv="refresh"]')).toHaveLength(0);
    const boot = document.head.querySelector('script')!;
    expect(boot.src).toContain('interactiveModuleBridge.js');
    expect(boot.dataset.token).toBe('session-token');
    expect(JSON.parse(boot.dataset.state!)).toEqual({ count: 4 });
    expect(document.querySelector('script[data-source]')?.getAttribute('data-source')).toBe('window.test = 1;');
    expect([...document.querySelectorAll('script')].every(script => !script.textContent)).toBe(true);
    runtime.dispose();
    expect(revokeObjectURL).toHaveBeenCalledTimes(createObjectURL.mock.calls.length);
  });

  it.each(['<script src="https://example.com/a.js"></script>', '<script type="module">import "x"</script>', '<button onclick="alert(1)">点</button>', '<a href="javascript:alert(1)">点</a>'])('对不支持的脚本提供明确错误：%s', html => {
    expect(() => validateModuleHtml(html)).toThrow();
  });
});
