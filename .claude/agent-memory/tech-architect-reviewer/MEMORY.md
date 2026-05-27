# Agent Memory Index

- [Mindmap Architecture](mindmap-architecture.md) — mind-elixir removed, now d3-hierarchy + React SVG; top-down layout; MindmapRenderer/mindmapLayout/useZoomPan/NodeContextMenu structure
- [Mindmap Outline+Fullscreen Design](mindmap-outline-fullscreen.md) — approved technical architecture for sidebar outline view + fullscreen overlay feature (v1.1)
- [Mindmap V2 Rewrite Review](project-mindmap-v2-rewrite.md) — full code review of two-phase pipeline rewrite (2026-05-22): bugs, design gaps, correct decisions
- [epubjs Highlight Lifecycle](project-epubjs-highlight-lifecycle.md) — annotation must be registered AFTER display()+rendered, not before; display() returns void not Promise (type trap)
- [Mindmap SQL Tablename Bug](project-mindmap-sql-tablename-bug.md) — getNodeIdsWithSentences JOINs dead table mind_map_nodes instead of mm_nodes; fix + loadMindmap Promise.all split
