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
  let texts = JSON.parse(boot.dataset.texts || '{}');
  let textEditing = false;
  // 模块在哪：{ page, topic, id }；宿主在页面改名等情况下会再发一次
  let context = Object.freeze(JSON.parse(boot.dataset.context || 'null') || { page: '', topic: null, id: null });
  const en = boot.dataset.lang === 'en';
  const send = (type, value) => parent.postMessage({ channel: 'reading-module-v1', token, type, value }, '*');
  // 调 app 动作：callId 关联宿主的 callResult，60 秒没回就报超时
  let callSeq = 0;
  const pendingCalls = new Map();
  const call = (action, params) => new Promise((resolve, reject) => {
    if (typeof action !== 'string' || !action) throw new Error(en ? 'Action name must be a string' : '动作名必须是字符串');
    const copy = params === undefined ? {} : JSON.parse(JSON.stringify(params));
    const callId = ++callSeq;
    const timer = setTimeout(() => {
      pendingCalls.delete(callId);
      reject(new Error(en ? 'The app did not respond in time' : 'app 没有及时响应，请稍后再试'));
    }, 60000);
    pendingCalls.set(callId, { resolve, reject, timer });
    parent.postMessage({ channel: 'reading-module-v1', token, type: 'call', callId, action, params: copy }, '*');
  });
  const replaceState = next => {
    state = next;
    window.dispatchEvent(new CustomEvent('reading:state'));
  };
  Object.defineProperty(window, 'readingModule', { value: Object.freeze({
    getContext: () => context,
    call,
    getState: () => structuredClone(state),
    isTextEditing: () => textEditing,
    getText: (id, fallback) => Object.prototype.hasOwnProperty.call(texts, id) ? texts[id] : fallback,
    setText: (id, value) => {
      if (!textEditing) return;
      if (typeof id !== 'string' || !id || typeof value !== 'string') throw new Error('文字需要稳定 ID 和文本内容');
      const next = { ...texts, [id]: value };
      if (new TextEncoder().encode(JSON.stringify(next)).byteLength > 65536) throw new Error('模块文字最多 64 KB');
      texts = next;
      window.dispatchEvent(new CustomEvent('reading:texts'));
      send('texts', texts);
    },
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
    if (event.data.type === 'texts') { texts = event.data.value; window.dispatchEvent(new CustomEvent('reading:texts')); }
    if (event.data.type === 'textEditing') { textEditing = event.data.value === true; window.dispatchEvent(new CustomEvent('reading:text-editing')); }
    if (event.data.type === 'context') { context = Object.freeze({ ...event.data.value }); window.dispatchEvent(new CustomEvent('reading:context')); }
    if (event.data.type === 'data' && typeof event.data.name === 'string') {
      window.dispatchEvent(new CustomEvent('reading:data', { detail: { name: event.data.name, value: event.data.value ?? null } }));
    }
    if (event.data.type === 'callResult') {
      const pending = pendingCalls.get(event.data.callId);
      if (!pending) return;
      pendingCalls.delete(event.data.callId);
      clearTimeout(pending.timer);
      if (event.data.ok) pending.resolve(event.data.value ?? null);
      else pending.reject(new Error(String(event.data.error || (en ? 'Action failed' : '操作失败'))));
    }
  });
  // 文字模式保留浏览器的选择/输入默认行为，暂停作者组件的点击与快捷键。
  for (const type of ['click', 'pointerdown', 'mousedown', 'keydown']) {
    document.addEventListener(type, event => {
      if (!textEditing) return;
      event.stopImmediatePropagation();
      if (type === 'click') event.preventDefault();
      // 回车（或 Esc）= 改完了：先失焦让文本框把最后一笔存下，再请宿主退出文字模式；Shift+回车照常换行，输入法选字时的回车不算
      if (type === 'keydown' && (event.key === 'Escape' || (event.key === 'Enter' && !event.shiftKey))
        && !event.isComposing && event.keyCode !== 229) {
        event.preventDefault();
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
        send('finishTextEditing', true);
      }
    }, true);
  }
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
