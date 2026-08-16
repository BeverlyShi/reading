// vendor 自 evilmartians/agent-prism 的导出面（见 VENDOR.md）。
// 与上游 packages/ui/src/index.ts 不同：去掉了 `?raw` 源码导出与 ThemePalette，只留组件本体。

export { Avatar } from "./components/Avatar";
export { Badge, type BadgeProps } from "./components/Badge";
export { BrandLogo } from "./components/BrandLogo";
export { Button } from "./components/Button";
export {
  CollapseAllButton,
  ExpandAllButton,
} from "./components/CollapseAndExpandControls";
export { CollapsibleSection } from "./components/CollapsibleSection";
export { CopyButton } from "./components/CopyButton";
export { IconButton, type IconButtonProps } from "./components/IconButton";
export { PriceBadge } from "./components/PriceBadge";
export { SearchInput } from "./components/SearchInput";
export { SpanBadge } from "./components/SpanBadge";
export { SpanStatus } from "./components/SpanStatus";
export { TextInput, type TextInputProps } from "./components/TextInput";
export { TimestampBadge } from "./components/TimestampBadge";
export { TokensBadge } from "./components/TokensBadge";
export { Tabs } from "./components/Tabs";
export { TabSelector } from "./components/TabSelector";
export { TreeView } from "./components/TreeView";

export {
  SpanCard,
  type SpanCardViewOptions,
} from "./components/SpanCard/SpanCard";

export { TraceList } from "./components/TraceList/TraceList";

export { DetailsView } from "./components/DetailsView/DetailsView";

export {
  TraceViewer,
  type TraceViewerProps,
  type TraceViewerData,
  type TraceRecordWithDisplayData,
  type TraceViewerLayoutProps,
} from "./components/TraceViewer/TraceViewer";
export { TraceViewerPlaceholder } from "./components/TraceViewer/TraceViewerPlaceholder";
export { TraceViewerTreeViewContainer } from "./components/TraceViewer/TraceViewerTreeViewContainer";

export { useIsMobile, useIsMounted } from "./components/shared";
