/**
 * ui-prompts.js — Tab 2：三段 system prompt 编辑器
 * 编辑即存 localStorage；「恢复默认」逐段生效。
 */

import { el, clear } from './dom.js';
import { PROMPT_DEFS, DEFAULT_PROMPTS } from './prompts.js';

export function renderPrompts(container, prompts, { onChange, onReset }) {
  clear(container);
  PROMPT_DEFS.forEach(def => {
    const dirty = prompts[def.key] !== DEFAULT_PROMPTS[def.key];
    const ta = el('textarea', { spellcheck: false });
    ta.value = prompts[def.key];
    ta.addEventListener('input', () => onChange(def.key, ta.value));

    container.append(el('div', { class: 'prompt-block' }, [
      el('div', { class: 'prompt-head' }, [
        el('span', { class: 'stage-tag', text: `Stage ${def.stage}` }),
        el('b', { text: `${def.label} prompt` }),
        dirty ? el('span', { class: 'muted', text: '已改写' }) : el('span', { class: 'muted', text: '默认' }),
        el('span', { class: 'muted', text: `${prompts[def.key].length} 字` }),
        el('button', {
          class: 'btn btn-mini',
          text: '恢复默认',
          style: 'margin-left:auto',
          onclick: () => onReset(def.key),
        }),
      ]),
      ta,
    ]));
  });
}
