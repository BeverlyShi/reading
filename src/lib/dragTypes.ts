/**
 * dragTypes — 跨组件 HTML5 拖拽的 dataTransfer 类型约定。
 *
 * 拖出方和接收方往往不在同一个组件树里（首页主题卡 → 侧栏），靠一个自定义 MIME 对上暗号：
 * 接收方在 dragover 阶段只能看 `types`（拿不到值），据此决定要不要亮落点；drop 时再取值。
 */

/** 拖一个主题：值是主题页 rel（如 `questions/标题.md`）。侧栏「主题」区收到即固定 */
export const TOPIC_DRAG_TYPE = 'application/x-wenji-topic';

/** 拖一个订阅源：值是 feed id。侧栏订阅文件夹收到即放进去，「订阅」父项收到即移出到未归类 */
export const FEED_DRAG_TYPE = 'application/x-wenji-feed';
