import type { ParseSource } from './parsers/base';
import { isTauri } from './env';

export async function pickEpubFiles(): Promise<ParseSource[]> {
  if (isTauri()) {
    const { open } = await import('@tauri-apps/plugin-dialog');
    const result = await open({
      multiple: true,
      filters: [{ name: 'EPUB', extensions: ['epub'] }],
    });
    if (!result) return [];
    const paths = Array.isArray(result) ? result : [result];
    return paths.map(path => ({ type: 'path', path }) satisfies ParseSource);
  }

  // Browser fallback: native file input
  return new Promise(resolve => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.epub';
    input.multiple = true;

    let settled = false;
    const settle = (sources: ParseSource[]) => {
      if (settled) return;
      settled = true;
      resolve(sources);
    };

    input.addEventListener('change', () => {
      const files = Array.from(input.files ?? []);
      settle(files.map(file => ({ type: 'file', file, path: file.name }) satisfies ParseSource));
    });

    const onWindowFocus = () => {
      window.removeEventListener('focus', onWindowFocus);
      setTimeout(() => settle([]), 300);
    };
    window.addEventListener('focus', onWindowFocus);

    input.click();
  });
}

export async function pickBookFiles(): Promise<ParseSource[]> {
  if (isTauri()) {
    const { open } = await import('@tauri-apps/plugin-dialog');
    const result = await open({
      multiple: true,
      filters: [{ name: 'Books', extensions: ['epub', 'pdf'] }],
    });
    if (!result) return [];
    const paths = Array.isArray(result) ? result : [result];
    return paths.map(path => ({ type: 'path', path }) satisfies ParseSource);
  }

  return new Promise(resolve => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.epub,.pdf';
    input.multiple = true;

    let settled = false;
    const settle = (sources: ParseSource[]) => {
      if (settled) return;
      settled = true;
      resolve(sources);
    };

    input.addEventListener('change', () => {
      const files = Array.from(input.files ?? []);
      settle(files.map(file => ({ type: 'file', file, path: file.name }) satisfies ParseSource));
    });

    const onWindowFocus = () => {
      window.removeEventListener('focus', onWindowFocus);
      setTimeout(() => settle([]), 300);
    };
    window.addEventListener('focus', onWindowFocus);

    input.click();
  });
}

export function getExtension(filePath: string): string {
  return filePath.split('.').pop()?.toLowerCase() ?? '';
}

export function getFileName(filePath: string): string {
  return filePath.split(/[/\\]/).pop() ?? filePath;
}
