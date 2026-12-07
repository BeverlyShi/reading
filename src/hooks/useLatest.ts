import { useInsertionEffect, useRef, type RefObject } from 'react';

/**
 * 「拿最新值」的 ref：事件处理、定时器、外部订阅里读 `.current` 总是最近一次渲染的值，
 * 又不用把它放进 effect 依赖。
 *
 * 以前的写法是渲染中直接 `ref.current = value`——React Compiler 认为渲染中写 ref 不安全，会整个跳过那个组件。
 * 这里改在 insertion effect 里写：提交时比任何 layout effect / 事件都早，读到的照样是最新值。
 * 只是**渲染过程中**读 `.current` 拿到的是上一次提交的值（本来也不该在渲染中读）。
 */
export function useLatest<T>(value: T): RefObject<T> {
  const ref = useRef(value);
  useInsertionEffect(() => {
    ref.current = value;
  });
  return ref;
}
