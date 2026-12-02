import { checkModuleHtml, type ModuleHtmlIssueKind } from '@reading/core/wikiModuleSpec';
import type { ModuleState, ModuleTexts } from '@/services/wiki/interactiveModule';
import i18n, { currentUiLanguage } from '@/i18n';
import bridgeUrl from './interactiveModuleBridge.js?url&no-inline';

export const MODULE_CHANNEL = 'reading-module-v1';

/** 模块在哪（桥里 readingModule.getContext() 的返回值） */
export interface ModuleContext {
  page: string;
  topic: string | null;
  id: string | null;
}

/** 检查规则在 core（MCP 写入前也跑同一套），这里只把问题种类翻成界面文案 */
const HTML_ISSUE_TEXT = {
  'too-large': 'editor:module.htmlTooLarge',
  'external-script': 'editor:module.externalScripts',
  'inline-handler': 'editor:module.inlineHandlers',
} as const satisfies Record<ModuleHtmlIssueKind, string>;

function parseModule(html: string): Document {
  const issue = checkModuleHtml(html);
  if (issue) throw new Error(i18n.t(HTML_ISSUE_TEXT[issue.kind]));
  return new DOMParser().parseFromString(html, 'text/html');
}

export function validateModuleHtml(html: string): void { parseModule(html); }

/** blob 文档继承宿主 CSP；宿主只需允许 blob 脚本，不需要 unsafe-inline/eval。 */
export function createModuleRuntime(html: string, token: string, initialState: ModuleState, reactModule?: { code: string; css: string; runtimes?: readonly string[] }, texts: ModuleTexts = {}, context: ModuleContext = { page: '', topic: null, id: null }) {
  const doc = parseModule(html);
  const urls: string[] = [];
  const blobUrl = (source: string, type: string) => {
    const url = URL.createObjectURL(new Blob([source], { type }));
    urls.push(url);
    return url;
  };
  try {
    // 禁止作者替换策略、基址、刷新或嵌入其他文档。
    doc.querySelectorAll('meta, base, iframe, frame, frameset, object, embed, link').forEach(element => element.remove());
    const scriptUrl = new URL(bridgeUrl, window.location.href).href;
    const runtimeUrl = (name: string) => new URL(`/module-runtime/${name}.js`, window.location.href).href;
    const reactUrl = runtimeUrl('react');
    const extraUrls = (reactModule?.runtimes ?? []).map(runtimeUrl);
    for (const script of doc.querySelectorAll('script')) {
      if (script.type === 'application/json') continue;
      const runner = doc.createElement('script');
      runner.src = scriptUrl;
      runner.dataset.source = script.textContent ?? '';
      script.replaceWith(runner);
    }
    const policy = doc.createElement('meta');
    policy.httpEquiv = 'Content-Security-Policy';
    policy.content = `default-src 'none'; script-src ${scriptUrl} ${reactModule ? [reactUrl, ...extraUrls].join(' ') : ''} blob:; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none'; frame-src 'none'; worker-src 'none'; base-uri 'none'; form-action 'none'`;
    const charset = doc.createElement('meta');
    charset.setAttribute('charset', 'utf-8');
    const style = doc.createElement('style');
    style.textContent = 'html{overflow-x:hidden}body{display:flow-root;margin:0;box-sizing:border-box;min-width:0}*,*::before,*::after{box-sizing:border-box}img,svg,canvas{max-width:100%}';
    const boot = doc.createElement('script');
    boot.src = scriptUrl;
    boot.dataset.token = token;
    boot.dataset.state = JSON.stringify(initialState);
    boot.dataset.texts = JSON.stringify(texts);
    boot.dataset.context = JSON.stringify(context);
    boot.dataset.lang = currentUiLanguage();
    doc.head.prepend(charset, policy, style, boot);
    if (reactModule) {
      const library = doc.createElement('script');
      library.src = reactUrl;
      const styles = doc.createElement('style');
      styles.textContent = reactModule.css;
      doc.head.append(styles, library);
      for (const url of extraUrls) {
        const extra = doc.createElement('script');
        extra.src = url;
        doc.head.append(extra);
      }
      const root = doc.createElement('div');
      root.id = 'reading-module-root';
      const runner = doc.createElement('script');
      runner.src = scriptUrl;
      runner.dataset.source = reactModule.code;
      doc.body.append(root, runner);
    }
    return {
      url: blobUrl(`<!doctype html>${doc.documentElement.outerHTML}`, 'text/html'),
      dispose: () => urls.forEach(url => URL.revokeObjectURL(url)),
    };
  } catch (error) {
    urls.forEach(url => URL.revokeObjectURL(url));
    throw error;
  }
}
