/** 作为独立静态资源加载到 opaque-origin iframe；没有宿主应用依赖。 */
(() => {
  const boot = document.currentScript;
  const source = boot.getAttribute('data-source');
  if (source !== null) {
    // 在沙箱自身创建 URL，并保持 parser-blocking 顺序及原生 DOMContentLoaded 语义。
    // write 的内容只有浏览器生成的 URL，绝不拼入作者提供的 HTML/JS。
    const url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
    window.addEventListener('load', () => URL.revokeObjectURL(url), { once: true });
    document.write('<script src="' + url + '"></script>');
    return;
  }
  const token = boot.dataset.token;
  let state = JSON.parse(boot.dataset.state);
  const send = (type, value) => parent.postMessage({ channel: 'reading-module-v1', token, type, value }, '*');
  const replaceState = next => {
    state = next;
    window.dispatchEvent(new CustomEvent('reading:state'));
  };
  Object.defineProperty(window, 'readingModule', { value: Object.freeze({
    getState: () => structuredClone(state),
    setState: next => {
      const copy = JSON.parse(JSON.stringify(next));
      if (!copy || typeof copy !== 'object' || Array.isArray(copy) || new TextEncoder().encode(JSON.stringify(copy)).byteLength > 65536) throw new Error('状态必须是 JSON 对象（最多 64 KB）');
      replaceState(copy);
      send('state', copy);
    },
  }) });
  window.addEventListener('message', event => {
    if (event.source !== parent || event.data?.channel !== 'reading-module-v1' || event.data?.token !== token) return;
    if (event.data.type === 'state') replaceState(event.data.value);
  });
  window.addEventListener('error', event => send('error', event.message || '模块资源加载失败'));
  window.addEventListener('unhandledrejection', event => send('error', String(event.reason)));
  window.addEventListener('DOMContentLoaded', () => {
    let previousHeight = 0;
    const resize = () => {
      const root = document.getElementById('reading-module-root');
      const bodyStyle = getComputedStyle(document.body);
      const contentHeight = root
        ? root.getBoundingClientRect().height + parseFloat(bodyStyle.paddingTop) + parseFloat(bodyStyle.paddingBottom)
        : document.body.getBoundingClientRect().height;
      // React Portal 不占正文高度；给浮层留出空间，避免 Dialog/Select 被短 iframe 裁掉。
      const overlayHeight = root ? Math.max(0, ...Array.from(document.querySelectorAll('[role="dialog"],[role="listbox"],[role="menu"],[role="tooltip"],[data-slot="popover-content"]'))
        .filter(element => element.getClientRects().length > 0)
        .map(element => {
          const style = getComputedStyle(element);
          // Sheet 铺满视口，不能用视口高度反推 iframe；使用稳定空间供面板显示。
          if (style.position === 'fixed' && style.top !== 'auto' && style.bottom !== 'auto') return 480;
          return Math.max(element.scrollHeight, element.getBoundingClientRect().height);
        })) : 0;
      const height = Math.ceil(contentHeight + (overlayHeight ? overlayHeight + 48 : 0));
      if (height !== previousHeight) { previousHeight = height; send('height', height); }
    };
    new ResizeObserver(resize).observe(document.body);
    if (document.getElementById('reading-module-root')) {
      new ResizeObserver(resize).observe(document.getElementById('reading-module-root'));
      new MutationObserver(resize).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'style', 'hidden'] });
    }
    resize();
    send('ready');
  });
})();
